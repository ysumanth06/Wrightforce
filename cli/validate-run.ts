/**
 * Automated Post-Run Sign-Off & Hygiene Validator (adapted from `sf-qa-tcr` `validate.py`).
 * Checks:
 *  - Blank template SHA-256 hash unchanged
 *  - Output `.docx` opens cleanly
 *  - Every PASS row has a blank Comments cell; every FAIL/BLOCKED row has a comment
 *  - Zero frontdoor/sid/token secret patterns across report and work files
 *  - Screenshot manifest completeness & zero [MISSING SCREENSHOT] markers
 *  - Retry log exists whenever retries occurred
 */

import * as fs from 'fs';
import * as path from 'path';
import { inspectDocxFile, sha256File, type TcrSummary } from '../reporters/tcr-docx-reporter';
import { containsSecretPattern, redactError } from '../utils/redact';
import { EXIT_CODE_OK, EXIT_CODE_TEST_FAIL } from '../utils/org-guard';

export interface HygieneCheckResult {
  name: string;
  passed: boolean;
  reason: string;
}

export interface ValidateRunInput {
  tcrDocxPath?: string;
  summaryJsonPath?: string;
  retryLogPath?: string;
  workDir?: string;
  blankTemplatePath?: string;
  expectedBlankHash?: string;
  expectedScreenshotCount?: number;
}

export interface ValidateRunReport {
  passed: boolean;
  checks: HygieneCheckResult[];
}

export async function validateRunArtifacts(input: ValidateRunInput): Promise<ValidateRunReport> {
  const checks: HygieneCheckResult[] = [];

  // 1. Blank template integrity
  if (input.blankTemplatePath && input.expectedBlankHash) {
    if (!fs.existsSync(input.blankTemplatePath)) {
      checks.push({ name: 'blank_template_hash', passed: false, reason: 'Blank template missing.' });
    } else {
      const actual = sha256File(input.blankTemplatePath);
      const ok = actual === input.expectedBlankHash;
      checks.push({
        name: 'blank_template_hash',
        passed: ok,
        reason: ok ? 'Blank TCR template hash unchanged.' : 'Blank TCR template was modified!',
      });
    }
  }

  // 2. Inspect `.docx` report
  let docxText = '';
  if (input.tcrDocxPath) {
    if (!fs.existsSync(input.tcrDocxPath)) {
      checks.push({ name: 'tcr_opens', passed: false, reason: `TCR file not found: ${input.tcrDocxPath}` });
    } else {
      try {
        const info = await inspectDocxFile(input.tcrDocxPath);
        docxText = info.text;
        checks.push({
          name: 'tcr_opens',
          passed: info.valid,
          reason: info.valid ? 'TCR .docx opened and parsed cleanly.' : 'TCR .docx missing word/document.xml.',
        });

        // Verify PASS rows have blank Comments (last cell index 6 on gridSpan=2 step rows)
        // and FAIL/BLOCKED rows have non-empty Comments
        let passCommentViolations = 0;
        let failCommentViolations = 0;
        for (const row of info.tableRows) {
          // Step rows have 7 <w:tc> elements because col 0 has gridSpan=2:
          // [0]=GWT, [1]=DataSetup, [2]=Instruction, [3]=Expected, [4]=Result, [5]=Date, [6]=Comments
          if (row.length !== 7) continue;
          const resultVal = row[4].trim().toUpperCase();
          const commentVal = row[6].trim();
          if (resultVal === 'PASS' && commentVal.length > 0) passCommentViolations++;
          if ((resultVal === 'FAIL' || resultVal === 'BLOCKED') && commentVal.length === 0) {
            failCommentViolations++;
          }
        }
        checks.push({
          name: 'pass_comments_blank',
          passed: passCommentViolations === 0,
          reason:
            passCommentViolations === 0
              ? 'Every PASS row has a blank Comments cell.'
              : `${passCommentViolations} PASS row(s) have non-blank Comments.`,
        });
        checks.push({
          name: 'fail_comments_present',
          passed: failCommentViolations === 0,
          reason:
            failCommentViolations === 0
              ? 'Every FAIL/BLOCKED row includes a Comment.'
              : `${failCommentViolations} FAIL/BLOCKED row(s) missing Comments.`,
        });

        // Screenshot markers & embedded count
        const hasMissingMarker = docxText.includes('[MISSING SCREENSHOT]');
        const countMatches =
          input.expectedScreenshotCount === undefined ||
          info.embeddedMediaCount === input.expectedScreenshotCount;
        checks.push({
          name: 'screenshots_complete',
          passed: !hasMissingMarker && countMatches,
          reason:
            !hasMissingMarker && countMatches
              ? `Embedded screenshots (${info.embeddedMediaCount}) complete with zero missing markers.`
              : `Screenshot mismatch: embedded=${info.embeddedMediaCount}, expected=${input.expectedScreenshotCount ?? 'any'}, missingMarker=${hasMissingMarker}.`,
        });
      } catch (err) {
        checks.push({
          name: 'tcr_opens',
          passed: false,
          reason: `Could not open .docx: ${redactError(err)}`,
        });
      }
    }
  }

  // 3. Scan for secret patterns across docx + summary + retry-log + workDir text/json files
  const secretLeaks: string[] = [];
  if (docxText && containsSecretPattern(docxText)) {
    secretLeaks.push(input.tcrDocxPath || 'tcr.docx');
  }

  const filesToScan = new Set<string>();
  if (input.summaryJsonPath && fs.existsSync(input.summaryJsonPath)) filesToScan.add(input.summaryJsonPath);
  if (input.retryLogPath && fs.existsSync(input.retryLogPath)) filesToScan.add(input.retryLogPath);
  if (input.workDir && fs.existsSync(input.workDir)) {
    for (const entry of fs.readdirSync(input.workDir)) {
      if (/\.(json|log|txt|md)$/i.test(entry)) {
        filesToScan.add(path.join(input.workDir, entry));
      }
    }
  }

  for (const f of filesToScan) {
    const content = fs.readFileSync(f, 'utf8');
    if (containsSecretPattern(content)) {
      secretLeaks.push(path.basename(f));
    }
  }

  checks.push({
    name: 'zero_secret_leaks',
    passed: secretLeaks.length === 0,
    reason:
      secretLeaks.length === 0
        ? 'No frontdoor/sid/token secret patterns found in report or work artifacts.'
        : `Secret pattern detected in: ${secretLeaks.join(', ')}`,
  });

  // 4. Retry log presence when summary indicates retries happened
  if (input.summaryJsonPath && fs.existsSync(input.summaryJsonPath)) {
    try {
      const summary = JSON.parse(fs.readFileSync(input.summaryJsonPath, 'utf8')) as Partial<TcrSummary>;
      if ((summary.retriedRecords || 0) > 0) {
        const hasLog = Boolean(input.retryLogPath && fs.existsSync(input.retryLogPath));
        checks.push({
          name: 'retry_log_present',
          passed: hasLog,
          reason: hasLog
            ? 'retry-log.json present for retried records.'
            : `Summary reports ${summary.retriedRecords} retried record(s) but retry-log.json is missing.`,
        });
      }
    } catch {
      checks.push({ name: 'summary_json_valid', passed: false, reason: 'tcr-summary.json is not valid JSON.' });
    }
  }

  return {
    passed: checks.every((c) => c.passed),
    checks,
  };
}

const MANUAL_CHECKLIST = [
  'Every story Acceptance Criterion is covered by at least one UI check.',
  'All relevant access paths (Profile + PS + PSG) are represented.',
  'Every negative/hide scenario is paired with a positive page anchor.',
  'Only generic record labels (no real customer/PHI names) appear in the sign-off report.',
];

const RUBRIC_TEMPLATE = `
--- 100-Point QA Sign-Off Rubric (90+ Complete | 70-89 Review | <70 Fix Required) ---
  [ ] Spec & Change Coverage       / 20
  [ ] Access-Path Derivation       / 20
  [ ] Test Design / Consolidation  / 15
  [ ] Execution Fidelity           / 20
  [ ] Evidence Completeness        / 15
  [ ] Reporting & Comments         / 10
`;

async function main(): Promise<void> {
  const argv = process.argv.slice(2);
  const input: ValidateRunInput = {};
  let json = false;
  let rubric = false;

  for (let i = 0; i < argv.length; i++) {
    switch (argv[i]) {
      case '--tcr':
        input.tcrDocxPath = path.resolve(argv[++i] || '');
        break;
      case '--summary':
        input.summaryJsonPath = path.resolve(argv[++i] || '');
        break;
      case '--retry-log':
        input.retryLogPath = path.resolve(argv[++i] || '');
        break;
      case '--work-dir':
        input.workDir = path.resolve(argv[++i] || '');
        break;
      case '--blank':
        input.blankTemplatePath = path.resolve(argv[++i] || '');
        break;
      case '--expected-hash':
        input.expectedBlankHash = argv[++i];
        break;
      case '--json':
        json = true;
        break;
      case '--rubric':
        rubric = true;
        break;
    }
  }

  const report = await validateRunArtifacts(input);

  if (json) {
    console.log(JSON.stringify(report, null, 2));
  } else {
    for (const c of report.checks) {
      console.log(`${c.passed ? '✅ PASS' : '❌ FAIL'} [${c.name}] ${c.reason}`);
    }
    console.log('\n--- Manual Sign-Off Checklist ---');
    for (const item of MANUAL_CHECKLIST) console.log(`  [ ] ${item}`);
    if (rubric) console.log(RUBRIC_TEMPLATE);
  }

  process.exit(report.passed ? EXIT_CODE_OK : EXIT_CODE_TEST_FAIL);
}

if (require.main === module) {
  main().catch((err) => {
    console.error(`Validate-run failed: ${redactError(err)}`);
    process.exit(EXIT_CODE_TEST_FAIL);
  });
}
