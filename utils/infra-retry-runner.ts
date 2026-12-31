/**
 * Automatic Targeted Infra-Only Retry Orchestrator (Gap #1 / HC-5 / HC-8).
 *
 * Inspects Pass-1 Playwright JSON results, classifies every non-passing test via
 * `classifyFailure()`, and:
 *   1. Halts immediately on any CRITICAL_ABORT (exit 3) without retrying.
 *   2. Identifies ONLY infra-BLOCKED tests (`isInfraRetryable` + `canonicalResult === 'BLOCKED'`).
 *      Genuine assertion failures (`FAIL`) and hard access denials (`NOT APPLICABLE`) NEVER retry.
 *   3. Builds a targeted Playwright invocation re-running ONLY those infra-BLOCKED tests.
 *   4. Merges Pass-2 outcomes back into Pass-1 JSON strictly for infra-BLOCKED keys
 *      (never overwriting PASS, FAIL, or NOT APPLICABLE), and emits redacted `retry-log.json`.
 */

import * as fs from 'fs';
import { classifyFailure, type FailureCategory } from './failure-analyzer';
import type { JsonReport, JsonSpec, JsonSuite, JsonTest } from './playwright-result-summary';
import { isInfraRetryable } from './result-classifier';
import { writeRetryLog, type RetryLogEntry } from './retry-log';
import { redactSecrets } from './redact';

export interface InfraRetryTarget {
  key: string;
  file?: string;
  projectName?: string;
  specTitle: string;
  fullTitle: string;
  category: FailureCategory;
  message: string;
}

export interface InfraRetryPlan {
  infraTargets: InfraRetryTarget[];
  nonRetryableFailures: Array<{
    key: string;
    fullTitle: string;
    category: FailureCategory;
    canonicalResult: 'FAIL' | 'BLOCKED' | 'NOT APPLICABLE';
  }>;
  hasCriticalAbort: boolean;
  criticalAbortMessages: string[];
}

export interface MergedPlaywrightRetryResult {
  mergedReport: JsonReport;
  retriedCount: number;
  recoveredCount: number;
  stillBlockedCount: number;
  retryLogEntries: RetryLogEntry[];
}

export function makePlaywrightTestKey(projectName: string | undefined, fullTitle: string): string {
  return `${projectName || ''}||${fullTitle}`;
}

function escapeRegexLiteral(str: string): string {
  return str.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function walkReportTests(
  suite: JsonSuite & { file?: string },
  prefix: string[],
  inheritedFile: string | undefined,
  visitor: (ctx: {
    file?: string;
    spec: JsonSpec & { file?: string };
    test: JsonTest;
    fullTitle: string;
  }) => void,
): void {
  const file = suite.file || inheritedFile;
  const pathParts = [...prefix, suite.title].filter((t) => t !== '' && t !== undefined);
  for (const spec of (suite.specs || []) as Array<JsonSpec & { file?: string }>) {
    const fullTitle = [...pathParts, spec.title].join(' › ');
    for (const test of spec.tests || []) {
      visitor({ file: spec.file || file, spec, test, fullTitle });
    }
  }
  for (const child of (suite.suites || []) as Array<JsonSuite & { file?: string }>) {
    walkReportTests(child, pathParts, file, visitor);
  }
}

/**
 * Partition Pass-1 failures into infra-retryable BLOCKED targets vs non-retryable FAIL / N/A / CriticalAbort.
 */
export function extractInfraRetryTargets(report: JsonReport): InfraRetryPlan {
  const infraTargets: InfraRetryTarget[] = [];
  const nonRetryableFailures: InfraRetryPlan['nonRetryableFailures'] = [];
  const criticalAbortMessages: string[] = [];

  for (const top of (report.suites || []) as Array<JsonSuite & { file?: string }>) {
    walkReportTests(top, [], undefined, ({ file, spec, test, fullTitle }) => {
      const results = test.results || [];
      if (results.length === 0) return;
      const last = results[results.length - 1];
      if (last.status === 'passed' || last.status === 'skipped') return;

      const msg = redactSecrets(last.error?.message || '');
      const analysis = classifyFailure(msg, '');
      const key = makePlaywrightTestKey(test.projectName, fullTitle);

      if (analysis.category === 'CRITICAL_ABORT') {
        criticalAbortMessages.push(msg);
        nonRetryableFailures.push({
          key,
          fullTitle,
          category: analysis.category,
          canonicalResult: 'BLOCKED',
        });
        return;
      }

      if (analysis.canonicalResult === 'BLOCKED' && isInfraRetryable(analysis.category)) {
        infraTargets.push({
          key,
          file,
          projectName: test.projectName,
          specTitle: spec.title,
          fullTitle,
          category: analysis.category,
          message: msg,
        });
      } else {
        nonRetryableFailures.push({
          key,
          fullTitle,
          category: analysis.category,
          canonicalResult: analysis.canonicalResult,
        });
      }
    });
  }

  return {
    infraTargets,
    nonRetryableFailures,
    hasCriticalAbort: criticalAbortMessages.length > 0,
    criticalAbortMessages,
  };
}

/**
 * Build targeted `playwright test` CLI args to re-run ONLY the infra-BLOCKED specs/titles.
 */
export function buildTargetedRetryArgs(targets: readonly InfraRetryTarget[]): string[] {
  const args: string[] = ['playwright', 'test'];

  const uniqueFiles = [...new Set(targets.map((t) => t.file).filter((f): f is string => Boolean(f)))];
  if (uniqueFiles.length > 0) {
    args.push(...uniqueFiles);
  }

  const uniqueProjects = [
    ...new Set(targets.map((t) => t.projectName).filter((p): p is string => Boolean(p))),
  ];
  for (const proj of uniqueProjects) {
    args.push('--project', proj);
  }

  const uniqueTitles = [...new Set(targets.map((t) => t.specTitle).filter(Boolean))];
  if (uniqueTitles.length > 0) {
    const grepPattern = uniqueTitles.map(escapeRegexLiteral).join('|');
    args.push('--grep', grepPattern);
  }

  return args;
}

/**
 * Deep-clone Pass-1 Playwright JSON report and replace ONLY infra-eligible BLOCKED test results
 * with their Pass-2 retry outcomes (HC-5: never overwrites PASS, genuine FAIL, or NOT APPLICABLE).
 */
export function mergePlaywrightJsonReports(
  initialReport: JsonReport,
  retryReport: JsonReport,
  infraTargets: readonly InfraRetryTarget[],
): MergedPlaywrightRetryResult {
  const eligibleMap = new Map(infraTargets.map((t) => [t.key, t]));
  const retryByKey = new Map<string, JsonTest>();

  for (const top of (retryReport.suites || []) as Array<JsonSuite & { file?: string }>) {
    walkReportTests(top, [], undefined, ({ test, fullTitle }) => {
      const key = makePlaywrightTestKey(test.projectName, fullTitle);
      if (test.results && test.results.length > 0) {
        retryByKey.set(key, test);
      }
    });
  }

  const mergedReport = JSON.parse(JSON.stringify(initialReport)) as JsonReport;
  const now = new Date().toISOString();
  const retryLogEntries: RetryLogEntry[] = [
    {
      timestamp: now,
      event: 'infra_retry_batch_start',
      message: `Starting targeted infra-only retry for ${infraTargets.length} blocked test(s).`,
    },
  ];

  let retriedCount = 0;
  let recoveredCount = 0;
  let stillBlockedCount = 0;

  for (const top of (mergedReport.suites || []) as Array<JsonSuite & { file?: string }>) {
    walkReportTests(top, [], undefined, ({ test, fullTitle }) => {
      const key = makePlaywrightTestKey(test.projectName, fullTitle);
      const target = eligibleMap.get(key);
      if (!target) return; // Strictly untouched (PASS, genuine FAIL, N/A)

      const retryTest = retryByKey.get(key);
      if (!retryTest || !retryTest.results || retryTest.results.length === 0) return;

      const firstPassLast = test.results?.[test.results.length - 1];
      const retryLast = retryTest.results[retryTest.results.length - 1];

      // Preserve Pass-1 history in `results[]` with Pass-2 as final authoritative entry
      test.results = [...(test.results || []), ...retryTest.results];
      retriedCount++;

      const recovered = retryLast.status === 'passed';
      if (recovered) recoveredCount++;
      else stillBlockedCount++;

      retryLogEntries.push({
        timestamp: new Date().toISOString(),
        event: 'infra_block',
        tcId: target.specTitle,
        persona: target.projectName,
        failureCategory: target.category,
        attempt: 2,
        message: recovered
          ? `Recovered on infra retry (first pass: ${target.category} — ${firstPassLast?.error?.message?.slice(0, 120) || target.message.slice(0, 120)})`
          : `Still failing after infra retry (first pass: ${target.category}; retry: ${redactSecrets(retryLast.error?.message || retryLast.status).slice(0, 160)})`,
      });
    });
  }

  retryLogEntries.push({
    timestamp: new Date().toISOString(),
    event: 'infra_retry_complete',
    message: `Infra-only retry finished: retried=${retriedCount}, recovered=${recoveredCount}, remaining=${stillBlockedCount}.`,
  });

  return {
    mergedReport,
    retriedCount,
    recoveredCount,
    stillBlockedCount,
    retryLogEntries,
  };
}

/**
 * Convenience helper to persist merged JSON report and redacted `retry-log.json`.
 */
export function persistMergedRetryArtifacts(
  merged: MergedPlaywrightRetryResult,
  mainJsonPath: string,
  retryLogPath?: string,
): string {
  fs.writeFileSync(mainJsonPath, JSON.stringify(merged.mergedReport, null, 2), 'utf8');
  return writeRetryLog(merged.retryLogEntries, retryLogPath);
}
