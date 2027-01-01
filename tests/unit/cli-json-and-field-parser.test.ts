import { describe, it } from 'node:test';
import * as assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { extractReferencedObjects, parseStoryMarkdown } from '../../generators/story-parser';
import { emitStoryPlaywrightSpec } from '../../generators/story-spec-generator';
import { parseStoryCliArgs } from '../../cli/generate-story';
import { buildRunJsonPayload, parseRunArgs } from '../../cli/run';
import { parseVrFormula } from '../../utils/vr-formula-parser';

describe('Story parser field-object disambiguation & CLI JSON contracts', () => {
  it('[POS-01] ignores Object.Field__c suffix when extracting referenced objects', () => {
    const md = `
# SL-0001: Account Risk Tier

## Description
Add Account.Risk_Tier__c picklist (Low/Medium/High), required on edit for existing accounts.

## Acceptance Criteria
AC-1:
**Given** a Sales Rep on an Account record
**When** editing Account.Risk_Tier__c
**Then** Risk Tier picklist displays Low, Medium, High
`;
    const objects = extractReferencedObjects(md);
    assert.deepEqual(objects, ['Account']);

    const parsed = parseStoryMarkdown(md);
    assert.equal(parsed.storyId, 'SL-0001');
    assert.deepEqual(parsed.objects, ['Account']);
    const spec = emitStoryPlaywrightSpec(parsed);
    assert.ok(spec.includes("openRecord('Account'"));
    assert.ok(!spec.includes("openRecord('Risk_Tier__c'"));
  });

  it('[POS-02] preserves standalone custom objects and custom-object prefixes', () => {
    const objects = extractReferencedObjects(
      'Update Invoice__c and Custom_Order__c.Status__c alongside Contact records.',
    );
    assert.ok(objects.includes('Invoice__c'));
    assert.ok(objects.includes('Custom_Order__c'));
    assert.ok(objects.includes('Contact'));
    assert.ok(!objects.includes('Status__c'));
  });

  it('[POS-03] qa:story supports --json output cleanly', () => {
    const parsedArgs = parseStoryCliArgs(['--file', 'story.md', '--dry-run', '--json']);
    assert.equal(parsedArgs.json, true);
    assert.equal(parsedArgs.dryRun, true);

    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'wf-story-json-'));
    try {
      const storyFile = path.join(tmpDir, 'SL-0001.md');
      fs.writeFileSync(
        storyFile,
        `# SL-0001: Account Risk Tier\n\n## Acceptance Criteria\nAC-1:\n**Given** a Sales Rep on Account\n**When** viewing Account.Risk_Tier__c\n**Then** the field is visible\n`,
        'utf8',
      );
      const stdout = execFileSync(
        'node',
        ['--no-deprecation', '--import', 'tsx', 'cli/generate-story.ts', '--file', storyFile, '--dry-run', '--json'],
        { cwd: path.resolve(__dirname, '..', '..'), encoding: 'utf8' },
      );
      const parsed = JSON.parse(stdout);
      assert.equal(parsed.storyId, 'SL-0001');
      assert.deepEqual(parsed.objects, ['Account']);
      assert.equal(parsed.acCount, 1);
      assert.equal(parsed.dryRun, true);
      assert.ok(parsed.outPath.endsWith('sl-0001.spec.ts'));
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('[POS-04] qa:run parses --result-file and flags org-guard refusals (exit 2 & 4) in JSON payload', () => {
    const args = parseRunArgs(['--jira', 'SL-0001', '--json', '--result-file', 'reports/run.json']);
    assert.equal(args.resultFile, 'reports/run.json');
    assert.equal(args.json, true);
    assert.equal(args.jiraId, 'SL-0001');

    const okPayload = buildRunJsonPayload({
      exitCode: 0,
      jiraId: 'SL-0001',
      authMode: 'direct',
      reportMode: 'full-signoff',
      counts: { testsRan: 4, passed: 4, failed: 0, skipped: 0 },
      reportPaths: {
        jsonResults: 'test-results/playwright-results.json',
        htmlReport: 'reports/html/index.html',
        tcrSummary: 'reports/SL-0001-tcr-summary.json',
        tcrDocx: 'reports/SL-0001.docx',
      },
    });
    assert.equal(okPayload.blockedByOrgGuard, false);
    assert.equal(okPayload.reportPaths.tcrDocx, 'reports/SL-0001.docx');

    const allowlistRefusal = buildRunJsonPayload({
      exitCode: 2,
      jiraId: 'SL-0001',
      authMode: 'direct',
      reportMode: 'full-signoff',
      reason: 'Target org is not in allowlist.',
      reportPaths: { jsonResults: null, htmlReport: null, tcrSummary: null, tcrDocx: null },
    });
    assert.equal(allowlistRefusal.blockedByOrgGuard, true);
    assert.equal(allowlistRefusal.reason, 'Target org is not in allowlist.');

    const prodRefusal = buildRunJsonPayload({
      exitCode: 4,
      jiraId: 'SL-0001',
      authMode: 'direct',
      reportMode: 'full-signoff',
      reason: 'Production org blocked.',
      reportPaths: { jsonResults: null, htmlReport: null, tcrSummary: null, tcrDocx: null },
    });
    assert.equal(prodRefusal.blockedByOrgGuard, true);
  });

  it('[POS-05] parseVrFormula flags NOT(ISNEW()) as edit-only and extracts ISBLANK(TEXT(Field))', () => {
    const parsed = parseVrFormula('AND(NOT(ISNEW()), ISBLANK(TEXT(Risk_Tier__c)))');
    assert.equal(parsed.isEditOnly, true);
    assert.deepEqual(parsed.inputs, [
      { fieldApiName: 'Risk_Tier__c', action: 'clear', value: '' },
    ]);
  });
});
