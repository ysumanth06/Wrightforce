import { describe, it } from 'node:test';
import * as assert from 'node:assert/strict';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import {
  buildTcrDocx,
  inspectDocxFile,
  resolveUniqueTcrPath,
  sha256File,
  writeTcrSummary,
  type TcrPlan,
} from '../../reporters/tcr-docx-reporter';
import { validateRunArtifacts } from '../../cli/validate-run';
import { extractTcIdFromTitle } from '../../cli/tcr';
import { parseRunArgs } from '../../cli/run';

// Minimal valid 1x1 transparent PNG bytes
const TINY_PNG = Buffer.from(
  '89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000a49444154789c63000100000500010d0a2db40000000049454e44ae426082',
  'hex',
);

describe('Phase 4 PNB — Word .docx TCR Generator & Hygiene Validator', () => {
  it('[POS-01] builds valid .docx TCR with GWT rows, bullets, blank PASS comments, embedded PNG, and collision v2', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sf-qa-tcr-'));
    const blankPath = path.join(tmpDir, 'Blank TCR Report.docx');
    fs.writeFileSync(blankPath, 'stub-blank-template-bytes');
    const blankHash = sha256File(blankPath);

    const pngPath = path.join(tmpDir, 'shot1.png');
    fs.writeFileSync(pngPath, TINY_PNG);

    const plan: TcrPlan = {
      storyName: 'PROJ-777',
      completionDate: '12-30-2026',
      testCases: [
        {
          id: 'TC-1',
          steps: [
            {
              dataSetup: 'QA - Contact',
              instruction: '- Open Contact record\n- Verify License field',
              expected: 'License field is visible',
              result: 'PASS',
              completionDate: '12-30-2026',
              // Even if caller passes a comment on PASS, builder MUST strip it
              comments: 'Should be stripped on PASS',
            },
            {
              dataSetup: 'QA - Contact',
              instruction: '* Save invalid email',
              expected: 'Validation error displayed',
              result: 'FAIL',
              completionDate: '12-30-2026',
              comments: 'Failed with token sid=00D5e000001aBcD!AQEAQ12345678901234567890123456',
            },
          ],
        },
      ],
      screenshots: [
        { tcId: 'TC-1', caption: 'TC-1 / Test Rep / QA - Contact / PASS', filePath: pngPath },
      ],
    };

    const res1 = await buildTcrDocx(plan, tmpDir, blankPath);
    assert.ok(res1.tcrPath.endsWith('PROJ-777 QA TCR - 12-30-2026.docx'));
    assert.equal(res1.embeddedScreenshots, 1);
    assert.equal(res1.missingScreenshots.length, 0);
    assert.equal(sha256File(blankPath), blankHash); // Blank template untouched

    // Second build collides -> auto-suffixes " v2.docx"
    const res2 = await buildTcrDocx(plan, tmpDir, blankPath);
    assert.ok(res2.tcrPath.endsWith('PROJ-777 QA TCR - 12-30-2026 v2.docx'));

    // Inspect generated .docx XML
    const inspected = await inspectDocxFile(res1.tcrPath);
    assert.equal(inspected.valid, true);
    assert.equal(inspected.embeddedMediaCount, 1);
    assert.ok(inspected.text.includes('Given1:'));
    assert.ok(inspected.text.includes('Given2:'));
    assert.ok(!inspected.text.includes('Should be stripped on PASS'));
    assert.ok(!inspected.text.includes('AQEAQ1234567890'));

    // Automated validateRunArtifacts passes cleanly
    const summaryPath = path.join(tmpDir, 'tcr-summary.json');
    writeTcrSummary(
      {
        story: 'PROJ-777',
        orgAlias: 'qa',
        totals: { PASS: 1, FAIL: 1, BLOCKED: 0, 'NOT APPLICABLE': 0, total: 2 },
        retriedRecords: 0,
        missingScreenshots: [],
        tcrPath: res1.tcrPath,
        criticalAbort: false,
        cases: [{ id: 'TC-1', result: 'FAIL' }],
      },
      summaryPath,
    );

    const validation = await validateRunArtifacts({
      tcrDocxPath: res1.tcrPath,
      summaryJsonPath: summaryPath,
      blankTemplatePath: blankPath,
      expectedBlankHash: blankHash,
      expectedScreenshotCount: 1,
    });
    assert.equal(validation.passed, true);

    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it('[NEG-01] catches missing screenshots, missing FAIL comments, modified blank hash, secret leaks, and missing retry-log', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sf-qa-val-neg-'));
    const blankPath = path.join(tmpDir, 'Blank TCR Report.docx');
    fs.writeFileSync(blankPath, 'original');
    const origHash = sha256File(blankPath);

    const plan: TcrPlan = {
      storyName: 'PROJ-888',
      completionDate: '12-30-2026',
      testCases: [
        {
          id: 'TC-1',
          steps: [
            {
              dataSetup: 'QA - Account',
              instruction: '- Check field',
              expected: 'Visible',
              result: 'FAIL',
              completionDate: '12-30-2026',
              comments: '', // Missing required comment on FAIL!
            },
          ],
        },
      ],
      screenshots: [
        { tcId: 'TC-1', caption: 'TC-1 / Test Rep / FAIL', filePath: path.join(tmpDir, 'nonexistent.png') },
      ],
    };

    const built = await buildTcrDocx(plan, tmpDir, blankPath);
    assert.equal(built.missingScreenshots.length, 1);

    // Tamper blank template & plant a secret leak in workDir + retriedRecords without retry-log
    fs.writeFileSync(blankPath, 'tampered');
    fs.writeFileSync(
      path.join(tmpDir, 'leaked.log'),
      'https://acme--qa.sandbox.my.salesforce.com/secur/frontdoor.jsp?sid=secret123',
    );
    const summaryPath = path.join(tmpDir, 'tcr-summary.json');
    fs.writeFileSync(summaryPath, JSON.stringify({ retriedRecords: 2 }));

    const validation = await validateRunArtifacts({
      tcrDocxPath: built.tcrPath,
      summaryJsonPath: summaryPath,
      retryLogPath: path.join(tmpDir, 'missing-retry-log.json'),
      workDir: tmpDir,
      blankTemplatePath: blankPath,
      expectedBlankHash: origHash,
      expectedScreenshotCount: 1,
    });

    assert.equal(validation.passed, false);
    const byName = new Map(validation.checks.map((c) => [c.name, c.passed]));
    assert.equal(byName.get('blank_template_hash'), false);
    assert.equal(byName.get('fail_comments_present'), false);
    assert.equal(byName.get('screenshots_complete'), false);
    assert.equal(byName.get('zero_secret_leaks'), false);
    assert.equal(byName.get('retry_log_present'), false);

    // Boundary: refuses empty storyName or 0 testCases
    await assert.rejects(() => buildTcrDocx({ storyName: '', completionDate: '12-30-2026', testCases: [] }, tmpDir));
    assert.throws(() => resolveUniqueTcrPath('', tmpDir, '12-30-2026'));

    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it('[POS-02] extracts [TC-ID] from test titles and parses --tcr flag in qa:run', () => {
    assert.equal(extractTcIdFromTitle('[BL-Account-CRUD-admin-001] Read allowed', 1), 'BL-Account-CRUD-admin-001');
    assert.equal(extractTcIdFromTitle('Plain test title without bracket', 4), 'TC-4');
    const parsed = parseRunArgs(['--jira', 'PROJ-10', '--report-all', '--tcr', '--headless']);
    assert.equal(parsed.tcr, true);
    assert.equal(parsed.reportAll, true);
    assert.equal(parsed.jiraId, 'PROJ-10');
  });
});
