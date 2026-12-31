import * as dotenv from 'dotenv';
import * as fs from 'fs';
import * as path from 'path';
dotenv.config({ path: path.resolve(__dirname, '..', '.env') });
import { classifyFailure } from '../utils/failure-analyzer';
import {
  resolveScreenshotFromAttachments,
  type JsonAttachment,
  type JsonReport,
  type JsonSuite,
} from '../utils/playwright-result-summary';
import {
  consolidateCaseResult,
  formatConciseCaption,
  recountTotals,
  type CanonicalResult,
} from '../utils/result-classifier';
import { getLatestScreenshotPath } from '../utils/excel-reporter';
import {
  buildTcrDocx,
  writeTcrSummary,
  type TcrPlan,
  type TcrScreenshotItem,
  type TcrStep,
} from '../reporters/tcr-docx-reporter';
import { EXIT_CODE_CONFIG_OR_ALLOWLIST, EXIT_CODE_OK, EXIT_CODE_TEST_FAIL } from '../utils/org-guard';
import { readRetryLog } from '../utils/retry-log';
import { redactError } from '../utils/redact';

export interface TcrCliArgs {
  story: string;
  resultsFile: string;
  outDir: string;
  blank?: string;
  date: string;
  json: boolean;
}

function todayMmDdYyyy(): string {
  const now = new Date();
  const mm = String(now.getMonth() + 1).padStart(2, '0');
  const dd = String(now.getDate()).padStart(2, '0');
  const yyyy = now.getFullYear();
  return `${mm}-${dd}-${yyyy}`;
}

export function parseTcrArgs(argv: readonly string[]): TcrCliArgs {
  const root = path.resolve(__dirname, '..');
  const out: TcrCliArgs = {
    story: process.env.JIRA_ID || '',
    resultsFile: path.join(root, 'test-results', 'playwright-results.json'),
    outDir: path.join(root, 'reports'),
    date: todayMmDdYyyy(),
    json: false,
  };

  for (let i = 0; i < argv.length; i++) {
    switch (argv[i]) {
      case '--story':
        out.story = argv[++i] || '';
        break;
      case '--results':
        out.resultsFile = path.resolve(argv[++i] || out.resultsFile);
        break;
      case '--out-dir':
        out.outDir = path.resolve(argv[++i] || out.outDir);
        break;
      case '--blank':
        out.blank = path.resolve(argv[++i] || '');
        break;
      case '--date':
        out.date = argv[++i] || out.date;
        break;
      case '--json':
        out.json = true;
        break;
    }
  }
  return out;
}

export function extractTcIdFromTitle(title: string, fallbackIndex: number): string {
  const bracket = title.match(/^\[([A-Za-z0-9_-]+)\]/);
  if (bracket) return bracket[1];
  return `TC-${fallbackIndex}`;
}
function collectTestEntries(
  suite: JsonSuite,
  prefix: string[],
  out: Array<{
    title: string;
    persona: string;
    status: string;
    error: string;
    attachments?: JsonAttachment[];
  }>,
): void {
  const p = [...prefix, suite.title].filter(Boolean);
  for (const spec of suite.specs || []) {
    for (const t of spec.tests || []) {
      const results = t.results || [];
      if (results.length === 0) continue;
      const last = results[results.length - 1];
      if (last.status === 'skipped') continue;
      out.push({
        title: spec.title,
        persona: t.projectName || 'Default',
        status: last.status,
        error: last.error?.message || '',
        attachments: last.attachments,
      });
    }
  }
  for (const ch of suite.suites || []) collectTestEntries(ch, p, out);
}

async function main(): Promise<void> {
  const args = parseTcrArgs(process.argv.slice(2));
  if (!args.story) {
    console.error('Usage: npm run qa:tcr -- --story JIRA-1234 [--results FILE] [--blank FILE] [--out-dir DIR] [--json]');
    process.exit(EXIT_CODE_CONFIG_OR_ALLOWLIST);
  }
  if (!fs.existsSync(args.resultsFile)) {
    console.error(`Playwright JSON results not found: ${args.resultsFile}`);
    process.exit(EXIT_CODE_CONFIG_OR_ALLOWLIST);
  }

  const report = JSON.parse(fs.readFileSync(args.resultsFile, 'utf8')) as JsonReport;
  const entries: Array<{
    title: string;
    persona: string;
    status: string;
    error: string;
    attachments?: JsonAttachment[];
  }> = [];
  for (const s of report.suites || []) collectTestEntries(s, [], entries);

  if (entries.length === 0) {
    console.error('❌ ZERO-RUN=FAIL: No executed tests in results JSON.');
    process.exit(EXIT_CODE_TEST_FAIL);
  }

  const steps: TcrStep[] = [];
  const screenshots: TcrScreenshotItem[] = [];
  const rowResults: Array<{ result: CanonicalResult }> = [];

  entries.forEach((e, idx) => {
    let result: CanonicalResult = 'PASS';
    let comments = '';
    if (e.status !== 'passed') {
      const analysis = classifyFailure(e.error);
      result = analysis.canonicalResult;
      if (result === 'FAIL' || result === 'BLOCKED') {
        comments = `${e.persona} | ${analysis.category}: ${analysis.message.slice(0, 200)}`;
      }
    }
    rowResults.push({ result });
    const stepTcId = extractTcIdFromTitle(e.title, idx + 1);
    steps.push({
      dataSetup: `Persona: ${e.persona} (${stepTcId})`,
      instruction: `- Execute scenario: ${e.title}`,
      expected: 'Rendered Salesforce UI matches expected specification',
      result,
      completionDate: args.date,
      comments,
    });
    const shot =
      resolveScreenshotFromAttachments(e.attachments) ||
      getLatestScreenshotPath(e.title, e.persona);
    if (shot) {
      screenshots.push({
        tcId: stepTcId,
        caption: formatConciseCaption(stepTcId, e.persona, result),
        filePath: shot,
      });
    }
  });

  const plan: TcrPlan = {
    storyName: args.story,
    completionDate: args.date,
    testCases: [{ id: 'TC-1', steps }],
    screenshots,
  };

  const retryLogPath = path.join(path.dirname(args.resultsFile), 'retry-log.json');
  const retryEntries = readRetryLog(retryLogPath);
  const retriedRecords = retryEntries.filter((e) => e.event === 'infra_block').length;

  const built = await buildTcrDocx(plan, args.outDir, args.blank);
  const totals = recountTotals(rowResults);
  const caseRes = consolidateCaseResult(rowResults.map((r) => r.result));
  const summaryPath = path.join(args.outDir, `${args.story.replace(/[^A-Za-z0-9_-]/g, '_')}-tcr-summary.json`);
  const summary = {
    story: args.story,
    orgAlias: process.env.E2E_ADMIN_ALIAS || 'qa-sandbox',
    totals,
    retriedRecords,
    missingScreenshots: built.missingScreenshots,
    tcrPath: built.tcrPath,
    criticalAbort: retryEntries.some((e) => e.event === 'critical_abort'),
    cases: [{ id: 'TC-1', result: caseRes }],
  };
  writeTcrSummary(summary, summaryPath);

  if (args.json) {
    console.log(JSON.stringify(summary, null, 2));
  } else {
    console.log(`Story: ${summary.story}`);
    console.log(
      `PASS ${totals.PASS} | FAIL ${totals.FAIL} | BLOCKED ${totals.BLOCKED} | NOT APPLICABLE ${totals['NOT APPLICABLE']}`,
    );
    console.log(`TCR: ${built.tcrPath}`);
    console.log(`Summary: ${summaryPath}`);
  }

  const hasFailures = totals.FAIL > 0 || totals.BLOCKED > 0 || built.missingScreenshots.length > 0;
  process.exit(hasFailures ? EXIT_CODE_TEST_FAIL : EXIT_CODE_OK);
}

if (require.main === module) {
  main().catch((err) => {
    console.error(`TCR generation failed: ${redactError(err)}`);
    process.exit(EXIT_CODE_CONFIG_OR_ALLOWLIST);
  });
}
