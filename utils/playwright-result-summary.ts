import * as fs from 'fs';
import { classifyFailure } from './failure-analyzer';
import { redactSecrets } from './redact';

export interface JsonAttachment {
  name?: string;
  contentType?: string;
  path?: string;
  body?: string | Buffer;
}

export interface JsonTest {
  projectName?: string;
  results?: {
    status: string;
    error?: { message?: string };
    attachments?: JsonAttachment[];
  }[];
}

/**
 * Resolve the most relevant existing PNG screenshot directly from Playwright native
 * `testInfo.attach()` attachments before falling back to filename heuristic scanning.
 */
export function resolveScreenshotFromAttachments(
  attachments?: ReadonlyArray<JsonAttachment>,
): string | undefined {
  if (!attachments || attachments.length === 0) return undefined;
  const pngAttachments = attachments.filter(
    (a) =>
      typeof a.path === 'string' &&
      a.path.length > 0 &&
      (a.contentType === 'image/png' || a.path.toLowerCase().endsWith('.png')) &&
      fs.existsSync(a.path),
  );
  if (pngAttachments.length === 0) return undefined;

  // Prefer explicit sfPage.screenshot() attachments over generic final-state or runner screenshots
  const explicit = [...pngAttachments]
    .reverse()
    .find((a) => (a.name || '').startsWith('screenshot:') && a.name !== 'screenshot:final');
  if (explicit?.path) return explicit.path;

  const finalState = [...pngAttachments].reverse().find((a) => a.name === 'screenshot:final');
  if (finalState?.path) return finalState.path;

  return pngAttachments[pngAttachments.length - 1].path;
}

export interface JsonSpec {
  title: string;
  tests?: JsonTest[];
}

export interface JsonSuite {
  title: string;
  suites?: JsonSuite[];
  specs?: JsonSpec[];
}

export interface JsonReport {
  suites?: JsonSuite[];
}

export interface ExecutionCounts {
  testsRan: number;
  passed: number;
  failed: number;
  skipped: number;
}

function walkCounts(suite: JsonSuite, counts: ExecutionCounts): void {
  for (const spec of suite.specs || []) {
    for (const t of spec.tests || []) {
      const results = t.results || [];
      if (results.length === 0) continue;
      const last = results[results.length - 1];
      if (last.status === 'skipped') {
        counts.skipped++;
      } else if (last.status === 'passed') {
        counts.passed++;
        counts.testsRan++;
      } else {
        counts.failed++;
        counts.testsRan++;
      }
    }
  }
  for (const ch of suite.suites || []) {
    walkCounts(ch, counts);
  }
}

export function countExecutedTestsFromReport(report: JsonReport): ExecutionCounts {
  const counts: ExecutionCounts = { testsRan: 0, passed: 0, failed: 0, skipped: 0 };
  for (const top of report.suites || []) {
    walkCounts(top, counts);
  }
  return counts;
}

export function countExecutedTestsFromJsonFile(jsonPath: string): ExecutionCounts | null {
  if (!fs.existsSync(jsonPath)) return null;
  try {
    const raw = JSON.parse(fs.readFileSync(jsonPath, 'utf8')) as JsonReport;
    return countExecutedTestsFromReport(raw);
  } catch {
    return null;
  }
}

function collectFailures(
  suite: JsonSuite,
  prefix: string[],
  out: { title: string; projectName?: string; message: string }[],
): void {
  const path = [...prefix, suite.title].filter((t) => t !== '' && t !== undefined);
  for (const spec of suite.specs || []) {
    const sp = [...path, spec.title];
    for (const t of spec.tests || []) {
      const failed = t.results?.find((r) => r.status === 'failed');
      if (failed) {
        out.push({
          title: sp.join(' › '),
          projectName: t.projectName,
          message: failed.error?.message || '',
        });
      }
    }
  }
  for (const ch of suite.suites || []) {
    collectFailures(ch, path, out);
  }
}

export function summarizePlaywrightJsonFile(jsonPath: string): void {
  if (!fs.existsSync(jsonPath)) {
    console.log(`No results file: ${jsonPath}`);
    return;
  }

  const raw = JSON.parse(fs.readFileSync(jsonPath, 'utf8')) as JsonReport;
  const failures: { title: string; projectName?: string; message: string }[] = [];

  for (const top of raw.suites || []) {
    collectFailures(top, [], failures);
  }

  if (failures.length === 0) {
    console.log('\n✅ No failed tests in JSON report.\n');
    return;
  }

  console.log('\n--- Failed tests (from JSON) ---\n');
  for (const f of failures) {
    const safeMsg = redactSecrets(f.message || '');
    const a = classifyFailure(safeMsg, '');
    console.log(`• [${f.projectName || '—'}] ${f.title}`);
    console.log(`  RCA: ${a.category} — ${a.suggestedFix}`);
    console.log(`  ${safeMsg.split('\n')[0]?.slice(0, 220) || ''}\n`);
  }
}
