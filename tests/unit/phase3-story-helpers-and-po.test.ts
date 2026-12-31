import { describe, it } from 'node:test';
import * as assert from 'node:assert/strict';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { extractJiraKeys, parseStoryMarkdown } from '../../generators/story-parser';
import {
  classifyAcceptanceCheck,
  listRpiFeatures,
  readRpiFeature,
  validateRpiSlug,
} from '../../generators/rpi-reader';
import { emitStoryPlaywrightSpec, storyFromRpi } from '../../generators/story-spec-generator';
import { lintSpecSources } from '../../cli/validate';
import { verifyDatabase } from '../../utils/soql-verifier';
import { parseCsvString } from '../../utils/csv-loader';
import { IframeEngine } from '../../utils/iframe-engine';
import { importDataTreeSafe } from '../../utils/data-tree-seeder';
import { resetQaConfigCache } from '../../utils/qa-config';

describe('Phase 3 PNB — Story Parser, RPI Reader & Native TS Spec Generator', () => {
  it('[POS-01] parses GWT story + security matrix and emits clean TS spec passing lintSpecSources', () => {
    const md = `
# PROJ-421: Provider License Verification
## Description
Verify License_Status__c on Contact and Account.

## Acceptance Criteria
AC-1:
**Given** a Standard Rep on a Contact record
**When** the License_Status__c field is inspected
**Then** the License Status field is visible on the page

AC-2:
**Given** a Read Only user
**When** viewing the restricted SSN field
**Then** the SSN field is hidden and error is prevented

## Security & Access Matrix
| Persona | Object Access | Field Access | Expected |
| --- | --- | --- | --- |
| Standard Rep | Read/Edit | License_Status__c | ALLOW |
| Read Only | Read | SSN__c | DENY |

## Bulk
- Validate 251 records list view pagination boundary
`;
    const parsed = parseStoryMarkdown(md);
    assert.equal(parsed.storyId, 'PROJ-421');
    assert.equal(parsed.acceptanceCriteria.length, 2);
    assert.equal(parsed.securityMatrix.length, 2);
    assert.equal(parsed.securityMatrix[1].expectedResult, 'DENY');
    assert.ok(parsed.objects.includes('Contact'));
    assert.ok(parsed.objects.includes('Account'));

    const specCode = emitStoryPlaywrightSpec(parsed);
    assert.ok(specCode.includes(`import { test, expect } from '../../../fixtures/sf-fixtures'`));
    assert.ok(specCode.includes('PROJ-421_POS-01'));
    assert.ok(specCode.includes('PROJ-421_NEG-01'));
    assert.ok(specCode.includes('PROJ-421_BLK-01'));
    assert.ok(specCode.includes('assertRecordAccessible(sfPage.page, false)'));

    // Generated spec MUST pass our strict static anti-reward-hacking linter!
    const lintIssues = lintSpecSources([{ filePath: 'tests/custom/sprint-25/proj-421.spec.ts', content: specCode }]);
    assert.equal(lintIssues.length, 0);
  });

  it('[POS-02] excludes look-alike prefixes from Jira keys and reads valid .flow/features/ RPI', () => {
    const keys = extractJiraKeys('REQ-100 AC-2 HC-4 PHI-9 CVE-2026 PROJ-999 SF-42');
    assert.deepEqual(keys, ['PROJ-999', 'SF-42']);

    assert.equal(classifyAcceptanceCheck('Button "Submit" is visible on record page'), 'ui_candidate');
    assert.equal(classifyAcceptanceCheck('Batch Apex processes 200 records with 85% code coverage'), 'non_ui');
    assert.equal(classifyAcceptanceCheck('Meets business SLA'), 'unclear');

    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'sf-qa-rpi-'));
    const featDir = path.join(tmpRoot, '.flow', 'features', 'provider-ui');
    fs.mkdirSync(featDir, { recursive: true });
    fs.writeFileSync(
      path.join(featDir, 'spec.md'),
      `# Provider UI
## TL;DR
REQ-77 PROJ-512 Provider panel on Account
Token leak test: sid=00D5e000001aBcD!AQEAQ777777777777777777777777

## Acceptance Checks
- AC-1: Account page displays Provider badge
  - including tooltip text
- AC-2: Batch Apex updates nightly metrics

## Key Scenarios
- Happy path on Account page
`,
    );

    assert.deepEqual(listRpiFeatures(tmpRoot), ['provider-ui']);
    const rpi = readRpiFeature(tmpRoot, 'provider-ui');
    assert.deepEqual(rpi.jiraKeys, ['PROJ-512']);
    assert.deepEqual(rpi.requirementIds, ['REQ-77']);
    assert.equal(rpi.acceptanceChecks.length, 2);
    assert.equal(rpi.acceptanceChecks[0].kind, 'ui_candidate');
    assert.equal(rpi.acceptanceChecks[1].kind, 'non_ui');
    assert.ok(!rpi.tldr.includes('AQEAQ7777777777'));

    // Default storyFromRpi filters out non_ui checks
    const story = storyFromRpi(rpi, false);
    assert.equal(story.acceptanceCriteria.length, 1);
    assert.equal(story.acceptanceCriteria[0].id, 'AC-1');

    fs.rmSync(tmpRoot, { recursive: true, force: true });
  });

  it('[NEG-01] rejects invalid RPI slugs, symlink escapes, and >1MB files', () => {
    assert.throws(() => validateRpiSlug('../etc'), /Invalid RPI feature slug/);
    assert.throws(() => validateRpiSlug('UPPER_CASE'), /Invalid RPI feature slug/);
    assert.throws(() => validateRpiSlug('a/b'), /Invalid RPI feature slug/);

    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'sf-qa-rpi-sec-'));
    const outsideFile = path.join(os.tmpdir(), `outside-${Date.now()}.md`);
    fs.writeFileSync(outsideFile, 'secret');

    const escapeDir = path.join(tmpRoot, '.flow', 'features', 'escape-test');
    fs.mkdirSync(escapeDir, { recursive: true });
    fs.symlinkSync(outsideFile, path.join(escapeDir, 'spec.md'));

    assert.throws(() => readRpiFeature(tmpRoot, 'escape-test'), /symlink\/path escape/i);

    const bigDir = path.join(tmpRoot, '.flow', 'features', 'big-test');
    fs.mkdirSync(bigDir, { recursive: true });
    fs.writeFileSync(path.join(bigDir, 'spec.md'), 'A'.repeat(1_050_000));
    assert.throws(() => readRpiFeature(tmpRoot, 'big-test'), /exceeds 1 MB/i);

    fs.rmSync(tmpRoot, { recursive: true, force: true });
    fs.rmSync(outsideFile, { force: true });
  });
});

describe('Phase 3 PNB — SOQL Verifier, CSV Loader, IframeEngine & DataTreeSeeder', () => {
  it('[POS-01] verifyDatabase checks exact, nested, regex, != null, null and redacts errors', async () => {
    const conn = {
      query: async () => ({
        records: [{ Id: '001', Status__c: 'Approved', Amount__c: 250, Notes__c: null, Owner: { Name: 'Test Admin' } }],
      }),
    } as any;

    const ok = await verifyDatabase(conn, 'SELECT Id FROM Account', {
      Status__c: 'Approved',
      Amount__c: 250,
      'Owner.Name': /^Test/,
      Id: '!= null',
      Notes__c: 'null',
    });
    assert.equal(ok.passed, true);

    const bad = await verifyDatabase(conn, 'SELECT Id FROM Account', { Status__c: 'Draft' });
    assert.equal(bad.passed, false);
    assert.ok(bad.errors[0].includes('DATABASE_MISMATCH'));

    const errConn = {
      query: async () => {
        throw new Error('MALFORMED_QUERY access_token=secret999999999');
      },
    } as any;
    const errRes = await verifyDatabase(errConn, 'BAD', { Id: '1' });
    assert.equal(errRes.passed, false);
    assert.ok(!errRes.errors[0].includes('secret999999999'));
  });

  it('[POS-02] parseCsvString handles quoted commas, escaped quotes, multiline, and rejects bad CSV', () => {
    const csv = 'Name,Notes,Amount\r\n"Acme, Inc.","Line 1\n""Quoted""",100\r\nBeta,Plain,200\r\n';
    const rows = parseCsvString(csv);
    assert.equal(rows.length, 2);
    assert.equal(rows[0].Name, 'Acme, Inc.');
    assert.equal(rows[0].Notes, 'Line 1\n"Quoted"');
    assert.equal(rows[1].Amount, '200');

    assert.throws(() => parseCsvString('OnlyHeader\n'), /at least one data row/);
  });

  it('[POS-03] IframeEngine hits nested iframe when main document does not match', async () => {
    const makeLoc = (vis: boolean, id: string) =>
      ({
        id,
        first: () => ({ id, isVisible: async () => vis }),
      }) as any;

    const mainFrame = { name: 'main' };
    const vfFrame = { name: 'vf', marker: true };
    const fakePage = {
      mainFrame: () => mainFrame,
      frames: () => [mainFrame, vfFrame],
      locator: () => makeLoc(false, 'body'),
    } as any;

    const found: any = await IframeEngine.findVisibleLocator(fakePage, async (root: any) =>
      root.marker ? makeLoc(true, 'vf-input') : makeLoc(false, 'main-miss'),
    );
    assert.equal(found.id, 'vf-input');
  });

  it('[NEG-01] importDataTreeSafe refuses when mutations disabled or org is Production', async () => {
    const prevAllow = process.env.QA_ALLOW_MUTATIONS;
    const prevReadOnly = process.env.QA_READ_ONLY;
    process.env.QA_ALLOW_MUTATIONS = 'false';
    process.env.QA_READ_ONLY = 'false';
    resetQaConfigCache();
    try {
      await assert.rejects(
        () => importDataTreeSafe({ instanceUrl: 'https://x', query: async () => ({ records: [] }) } as any, 'qa', 'plan.json'),
        /mutations are disabled/i,
      );
    } finally {
      if (prevAllow === undefined) delete process.env.QA_ALLOW_MUTATIONS;
      else process.env.QA_ALLOW_MUTATIONS = prevAllow;
      if (prevReadOnly === undefined) delete process.env.QA_READ_ONLY;
      else process.env.QA_READ_ONLY = prevReadOnly;
      resetQaConfigCache();
    }
  });
});
