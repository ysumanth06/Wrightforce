import type { Reporter, Suite, TestCase, TestResult } from '@playwright/test/reporter';
import { classifyFailure } from '../utils/failure-analyzer';
import { generateExcelReport, getLatestScreenshotPath, type TestCaseResult } from '../utils/excel-reporter';
import { resolveScreenshotFromAttachments } from '../utils/playwright-result-summary';
import { formatConciseCaption, type CanonicalResult } from '../utils/result-classifier';
import { redactSecrets } from '../utils/redact';
import {
  getQaEvidenceLevel,
  getQaReportMode,
  shouldWriteFailureExcelReport,
  type QaEvidenceLevel,
  type QaReportMode,
} from '../utils/qa-config';

type Opts = { jiraId?: string; evidenceLevel?: QaEvidenceLevel; reportMode?: QaReportMode };

function projectNameFromTestCase(test: TestCase): string {
  let s: Suite | undefined = test.parent;
  while (s) {
    if (s.type === 'project') return s.title;
    const proj = s.project?.();
    if (proj?.name) return proj.name;
    s = s.parent;
  }
  return '';
}

/**
 * On run end, writes Excel QA report with RCA for failed tests (when QA_EXCEL_REPORT is not 'false').
 */
export default class RcaExcelReporter implements Reporter {
  private rows: TestCaseResult[] = [];

  constructor(private options: Opts = {}) {}

  onTestEnd(test: TestCase, result: TestResult): void {
    const reportMode = this.options.reportMode || getQaReportMode();
    const isFullSignoff = reportMode === 'full-signoff';
    if (!isFullSignoff && !shouldWriteFailureExcelReport()) return;
    if (!isFullSignoff && result.status !== 'failed' && result.status !== 'timedOut') return;
    if (result.status === 'skipped') return;

    const projectName = projectNameFromTestCase(test);
    const evidenceLevel = this.options.evidenceLevel || getQaEvidenceLevel();
    const titlePath = test.titlePath();
    const testTitle = titlePath[titlePath.length - 1] || test.title;
    const screenshotPath =
      resolveScreenshotFromAttachments(result.attachments) ||
      getLatestScreenshotPath(testTitle, projectName);
    const tcId = `TC-${String(this.rows.length + 1).padStart(3, '0')}`;

    if (result.status === 'passed') {
      this.rows.push({
        tcId,
        title: [...titlePath].join(' › '),
        profile: projectName,
        personaName: projectName,
        steps: 'Executed in Playwright Lightning session',
        expectedResult: 'Rendered UI matches specification',
        actualResult: 'PASS',
        status: 'PASS',
        notes: '',
        duration: result.duration,
        screenshotPath: evidenceLevel === 'light' ? undefined : screenshotPath,
        screenshotCaption: formatConciseCaption(tcId, projectName || 'Persona', 'PASS'),
      });
      return;
    }

    const rawMsg = result.error?.message || result.errors?.map((e) => e.message).join('\n') || '';
    const msg = redactSecrets(rawMsg);
    const analysis = classifyFailure(msg, '');
    const status: CanonicalResult = analysis.canonicalResult;

    this.rows.push({
      tcId,
      title: [...titlePath].join(' › '),
      profile: projectName,
      personaName: projectName,
      steps: 'See Playwright trace / stdout',
      expectedResult: 'Pass',
      actualResult: msg.slice(0, 500),
      status,
      rcaCategory: analysis.category,
      notes: status === 'NOT APPLICABLE' ? '' : `${analysis.category}: ${analysis.suggestedFix}`,
      duration: result.duration,
      screenshotPath: evidenceLevel === 'light' ? undefined : screenshotPath,
      screenshotCaption: formatConciseCaption(tcId, projectName || 'Persona', status),
    });
  }

  async onEnd(): Promise<void> {
    const reportMode = this.options.reportMode || getQaReportMode();
    const isFullSignoff = reportMode === 'full-signoff';
    if (!isFullSignoff && !shouldWriteFailureExcelReport()) return;
    if (this.rows.length === 0) return;

    const jira = this.options.jiraId || process.env.JIRA_ID || process.env.JIRA_PREFIX;
    const evidenceLevel = this.options.evidenceLevel || getQaEvidenceLevel();
    await generateExcelReport(this.rows, {
      jiraId: jira,
      environment: 'QA Sandbox',
      embedScreenshots: evidenceLevel === 'full',
    });
  }
}
