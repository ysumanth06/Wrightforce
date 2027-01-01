import * as dotenv from 'dotenv';
import * as fs from 'fs';
import * as path from 'path';
import { spawn } from 'child_process';
import {
  countExecutedTestsFromJsonFile,
  summarizePlaywrightJsonFile,
  type JsonReport,
} from '../utils/playwright-result-summary';
import {
  buildTargetedRetryArgs,
  extractInfraRetryTargets,
  mergePlaywrightJsonReports,
  persistMergedRetryArtifacts,
} from '../utils/infra-retry-runner';
import { writeRetryLog } from '../utils/retry-log';
import { formatDynamicFormsReport, readDynamicFormsFindings } from '../utils/dynamic-forms-detector';
import {
  EXIT_CODE_CONFIG_OR_ALLOWLIST,
  EXIT_CODE_CRITICAL_ABORT,
  EXIT_CODE_OK,
  EXIT_CODE_PRODUCTION_BLOCKED,
  EXIT_CODE_TEST_FAIL,
  isLoopbackUrl,
} from '../utils/org-guard';
import { redactError } from '../utils/redact';
import {
  getQaAuthMode,
  getQaAutoCleanupDays,
  getQaConfig,
  getQaConfigSummary,
  getQaDefaultObjects,
  getQaEvidenceLevel,
  getQaReportMode,
  getQaWorkers,
  isQaHeaded,
  isQaReadOnly,
  shouldRunPrecheck,
  shouldWriteFailureExcelReport,
  type QaAuthMode,
  type QaReportMode,
} from '../utils/qa-config';

dotenv.config({ path: path.resolve(__dirname, '..', '.env') });

const ROOT_DIR = path.resolve(__dirname, '..');
const JSON_RESULTS_FILE = path.join(ROOT_DIR, 'test-results', 'playwright-results.json');
const RETRY_JSON_RESULTS_FILE = path.join(ROOT_DIR, 'test-results', 'playwright-retry-results.json');
const RETRY_LOG_FILE = path.join(ROOT_DIR, 'test-results', 'retry-log.json');

type EvidenceLevel = 'light' | 'normal' | 'full';

interface RunOptions {
  tests: string[];
  objects: string[];
  jiraId?: string;
  evidence?: EvidenceLevel;
  headed?: boolean;
  headless?: boolean;
  lastFailed: boolean;
  noPrecheck: boolean;
  noExcel: boolean;
  noInfraRetry: boolean;
  reportAll: boolean;
  tcr: boolean;
  readOnly: boolean;
  allowMutations: boolean;
  authMode?: QaAuthMode;
  e2eUrl?: string;
  shard?: string;
  blob: boolean;
  junit: boolean;
  json: boolean;
  resultFile?: string;
  workers?: number;
}

export interface RunJsonReportPaths {
  jsonResults: string | null;
  htmlReport: string | null;
  tcrSummary: string | null;
  tcrDocx: string | null;
}

export interface RunJsonPayload {
  exitCode: number;
  jiraId: string | null;
  authMode: string;
  reportMode: QaReportMode;
  counts: { testsRan: number; passed: number; failed: number; skipped: number };
  blockedByOrgGuard: boolean;
  reason?: string;
  reportPaths: RunJsonReportPaths;
}

export function buildRunJsonPayload(params: {
  exitCode: number;
  jiraId?: string;
  authMode: string;
  reportMode: QaReportMode;
  counts?: { testsRan: number; passed: number; failed: number; skipped: number } | null;
  reason?: string;
  reportPaths: RunJsonReportPaths;
}): RunJsonPayload {
  const blockedByOrgGuard =
    params.exitCode === EXIT_CODE_CONFIG_OR_ALLOWLIST ||
    params.exitCode === EXIT_CODE_PRODUCTION_BLOCKED;
  return {
    exitCode: params.exitCode,
    jiraId: params.jiraId || null,
    authMode: params.authMode,
    reportMode: params.reportMode,
    counts: params.counts || { testsRan: 0, passed: 0, failed: 0, skipped: 0 },
    blockedByOrgGuard,
    ...(params.reason ? { reason: params.reason } : {}),
    reportPaths: params.reportPaths,
  };
}

export function isValidShardSpec(value: string): boolean {
  const m = value.trim().match(/^(\d+)\/(\d+)$/);
  if (!m) return false;
  const idx = Number.parseInt(m[1], 10);
  const total = Number.parseInt(m[2], 10);
  return total >= 1 && idx >= 1 && idx <= total;
}

function splitCsv(value: string | undefined): string[] {
  if (!value) return [];
  return value
    .split(',')
    .map((entry) => entry.trim())
    .filter(Boolean);
}

export function parseRunArgs(argv: readonly string[]): RunOptions {
  const args = argv;
  const options: RunOptions = {
    tests: [],
    objects: [],
    lastFailed: false,
    noPrecheck: false,
    noExcel: false,
    noInfraRetry: false,
    reportAll: false,
    tcr: false,
    readOnly: false,
    allowMutations: false,
    blob: false,
    junit: false,
    json: false,
  };

  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    switch (arg) {
      case '--tests':
        options.tests.push(...splitCsv(args[++i]));
        break;
      case '--objects':
        options.objects.push(...splitCsv(args[++i]));
        break;
      case '--jira':
        options.jiraId = args[++i];
        break;
      case '--evidence':
        options.evidence = args[++i] as EvidenceLevel;
        break;
      case '--headed':
        options.headed = true;
        options.headless = false;
        break;
      case '--headless':
        options.headless = true;
        options.headed = false;
        break;
      case '--workers':
        options.workers = Number.parseInt(args[++i] || '', 10);
        break;
      case '--last-failed':
        options.lastFailed = true;
        break;
      case '--no-precheck':
        options.noPrecheck = true;
        break;
      case '--no-excel':
        options.noExcel = true;
        break;
      case '--no-infra-retry':
        options.noInfraRetry = true;
        break;
      case '--report-all':
        options.reportAll = true;
        break;
      case '--tcr':
        options.tcr = true;
        break;
      case '--read-only':
      case '--no-seed':
        options.readOnly = true;
        break;
      case '--allow-mutations':
        options.allowMutations = true;
        break;
      case '--auth-mode': {
        const mode = args[++i];
        if (mode === 'direct' || mode === 'login-as') options.authMode = mode;
        break;
      }
      case '--e2e-url':
        options.e2eUrl = args[++i];
        break;
      case '--shard':
        options.shard = args[++i];
        break;
      case '--blob':
        options.blob = true;
        break;
      case '--junit':
        options.junit = true;
        break;
      case '--json':
        options.json = true;
        break;
      case '--result-file':
        options.resultFile = args[++i];
        break;
    }
  }

  return options;
}

function runCommand(
  command: string,
  args: string[],
  env: NodeJS.ProcessEnv = process.env,
  jsonMode = false,
): Promise<number> {
  const stdio = jsonMode ? (['inherit', process.stderr, process.stderr] as const) : 'inherit';
  return new Promise((resolve) => {
    const child =
      process.platform === 'win32' && (command === 'npm' || command === 'npx')
        ? spawn(process.env.ComSpec || 'cmd.exe', ['/d', '/s', '/c', command, ...args], {
            cwd: ROOT_DIR,
            stdio: stdio as 'inherit',
            shell: false,
            env,
          })
        : spawn(command, args, {
            cwd: ROOT_DIR,
            stdio: stdio as 'inherit',
            shell: false,
            env,
          });
    child.on('close', (code) => resolve(code ?? 1));
  });
}

function runCommandCapture(
  command: string,
  args: string[],
  env: NodeJS.ProcessEnv = process.env,
): Promise<{ exitCode: number; combinedOutput: string }> {
  return new Promise((resolve) => {
    const child =
      process.platform === 'win32' && (command === 'npm' || command === 'npx')
        ? spawn(process.env.ComSpec || 'cmd.exe', ['/d', '/s', '/c', command, ...args], {
            cwd: ROOT_DIR,
            stdio: ['inherit', 'pipe', 'pipe'],
            shell: false,
            env,
          })
        : spawn(command, args, {
            cwd: ROOT_DIR,
            stdio: ['inherit', 'pipe', 'pipe'],
            shell: false,
            env,
          });
    let combinedOutput = '';
    child.stdout?.on('data', (chunk: Buffer) => {
      const text = chunk.toString('utf8');
      combinedOutput += text;
      (env.QA_JSON_STDOUT === '1' ? process.stderr : process.stdout).write(chunk);
    });
    child.stderr?.on('data', (chunk: Buffer) => {
      const text = chunk.toString('utf8');
      combinedOutput += text;
      process.stderr.write(chunk);
    });
    child.on('close', (code) => resolve({ exitCode: code ?? 1, combinedOutput }));
  });
}

function extractPlainReasonFromOutput(raw: string, exitCode: number): string {
  const lines = raw
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);
  const guardLine = lines.find((l) =>
    /(production|allowlist|org.?guard|blocked|refusing|not allowlisted|empty allowlist)/i.test(l),
  );
  if (guardLine) return redactError(guardLine);
  const errLine = lines.find((l) => /(❌|error|failed|abort)/i.test(l));
  if (errLine) return redactError(errLine);
  if (exitCode === EXIT_CODE_PRODUCTION_BLOCKED) {
    return 'Production org blocked by fail-closed org-guard (exit 4).';
  }
  if (exitCode === EXIT_CODE_CONFIG_OR_ALLOWLIST) {
    return 'Target org rejected by allowlist or configuration guard (exit 2).';
  }
  return `Pre-check failed (exit ${exitCode}).`;
}

function persistResultFile(resultFile: string | undefined, payload: RunJsonPayload): void {
  if (!resultFile) return;
  const resolved = path.resolve(resultFile);
  fs.mkdirSync(path.dirname(resolved), { recursive: true });
  fs.writeFileSync(resolved, `${JSON.stringify(payload, null, 2)}\n`, 'utf8');
}

async function runPrecheck(
  objects: string[],
  readOnly: boolean,
  captureOutput: boolean,
  jsonMode = false,
): Promise<{ exitCode: number; combinedOutput: string }> {
  const resolvedObjects = objects.length > 0 ? objects : getQaDefaultObjects();
  const log = jsonMode ? console.error : console.log;
  log(`\n--- Pre-check (${resolvedObjects.join(', ')}) ---\n`);
  const precheckArgs = ['tsx', 'cli/precheck.ts', '--', '--objects', resolvedObjects.join(',')];
  if (readOnly) precheckArgs.push('--read-only');
  if (captureOutput) {
    return runCommandCapture('npx', precheckArgs, {
      ...process.env,
      ...(jsonMode ? { QA_JSON_STDOUT: '1' } : {}),
    });
  }
  const exitCode = await runCommand('npx', precheckArgs, process.env, jsonMode);
  return { exitCode, combinedOutput: '' };
}

function resolveEvidenceLevel(value: EvidenceLevel | undefined): EvidenceLevel {
  const fallback = getQaEvidenceLevel();
  return value === 'light' || value === 'normal' || value === 'full' ? value : fallback;
}

function resolveRunMode(options: RunOptions): boolean {
  if (options.headed === true) return true;
  if (options.headless === true) return false;
  return isQaHeaded();
}

async function main(): Promise<void> {
  const options = parseRunArgs(process.argv.slice(2));
  const evidence = resolveEvidenceLevel(options.evidence);
  const headed = resolveRunMode(options);
  const authMode: QaAuthMode = options.authMode ?? getQaAuthMode();
  const readOnly = options.readOnly || isQaReadOnly();
  const reportMode: QaReportMode = options.reportAll ? 'full-signoff' : getQaReportMode();
  const workers =
    authMode === 'login-as'
      ? 1
      : Number.isFinite(options.workers)
        ? Number(options.workers)
        : getQaWorkers();
  const objects = options.objects.length > 0 ? options.objects : getQaDefaultObjects();

  if (options.e2eUrl && !isLoopbackUrl(options.e2eUrl)) {
    console.error(
      `❌ Target A --e2e-url must be localhost/loopback (received: ${options.e2eUrl}). Refusing non-loopback URL.`,
    );
    process.exit(EXIT_CODE_CONFIG_OR_ALLOWLIST);
  }

  if (options.shard && !isValidShardSpec(options.shard)) {
    console.error(
      `❌ Invalid --shard value "${options.shard}". Expected "<index>/<total>" where 1 <= index <= total (e.g. 1/4).`,
    );
    process.exit(EXIT_CODE_CONFIG_OR_ALLOWLIST);
  }

  const runPrecheckEnabled = !options.e2eUrl && !options.noPrecheck && shouldRunPrecheck();
  const excelEnabled =
    !options.noExcel && (reportMode === 'full-signoff' || shouldWriteFailureExcelReport()) && evidence !== 'light';

  const log = options.json ? console.error : console.log;
  log('╔══════════════════════════════════════════════════╗');
  log('║   SF QA Automation - Run                         ║');
  log('╚══════════════════════════════════════════════════╝\n');

  log(`Config: ${getQaConfigSummary()}`);
  log(`Mode: ${headed ? 'headed' : 'headless'}`);
  log(`Auth mode: ${options.e2eUrl ? `local-preview (${options.e2eUrl})` : authMode}`);
  log(`Evidence: ${evidence}`);
  log(`Report mode: ${reportMode}`);
  log(`Read-only: ${readOnly ? 'yes' : 'no'}`);
  log(`Workers: ${workers}`);
  log(`Objects: ${objects.join(', ')}`);
  log(`Pre-check: ${runPrecheckEnabled ? 'on' : 'off'}`);
  log(`Excel report: ${excelEnabled ? 'on' : 'off'}`);

  if (runPrecheckEnabled) {
    const precheckResult = await runPrecheck(
      objects,
      readOnly,
      Boolean(options.json || options.resultFile),
      options.json,
    );
    if (precheckResult.exitCode !== 0) {
      const reason = extractPlainReasonFromOutput(
        precheckResult.combinedOutput,
        precheckResult.exitCode,
      );
      const payload = buildRunJsonPayload({
        exitCode: precheckResult.exitCode,
        jiraId: options.jiraId,
        authMode: options.e2eUrl ? 'local-preview' : authMode,
        reportMode,
        counts: null,
        reason,
        reportPaths: {
          jsonResults: null,
          htmlReport: null,
          tcrSummary: null,
          tcrDocx: null,
        },
      });
      persistResultFile(options.resultFile, payload);
      if (options.json) {
        console.log(JSON.stringify(payload, null, 2));
      } else {
        console.log('\nPre-check failed. Browser tests were not started.');
      }
      process.exit(precheckResult.exitCode);
    }
  }

  const nodeOpts = [process.env.NODE_OPTIONS, '--no-deprecation'].filter(Boolean).join(' ');
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    NODE_OPTIONS: nodeOpts,
    HEADED: headed ? 'true' : 'false',
    WORKERS: String(workers),
    DEFAULT_OBJECTS: objects.join(','),
    QA_EVIDENCE_LEVEL: evidence,
    QA_EXCEL_REPORT: excelEnabled ? 'true' : 'false',
    QA_REPORT_MODE: reportMode,
    QA_AUTH_MODE: authMode,
    QA_READ_ONLY: readOnly ? 'true' : 'false',
    QA_ALLOW_MUTATIONS: options.allowMutations ? 'true' : 'false',
  };

  if (options.jiraId) {
    env.JIRA_ID = options.jiraId;
  }
  if (options.e2eUrl) {
    env.E2E_LOCAL_URL = options.e2eUrl;
  }
  if (options.shard) {
    env.QA_SHARD = options.shard;
  }
  if (options.blob || options.shard) {
    env.QA_BLOB_REPORT = 'true';
  }
  if (options.junit) {
    env.QA_JUNIT_REPORT = 'true';
  }

  const testArgs = ['playwright', 'test'];
  if (options.shard) {
    testArgs.push(`--shard=${options.shard}`);
  }
  if (options.lastFailed) {
    testArgs.push('--last-failed');
  } else if (options.tests.length > 0) {
    testArgs.push(...options.tests);
  }

  log('\n--- Browser tests ---\n');
  let exitCode = await runCommand('npx', testArgs, env, options.json);
  let criticalAborted = false;

  // Automatic targeted infra-only retry pass (Gap #1 / HC-5 / HC-8)
  const infraRetryEnabled = !options.noInfraRetry && !options.lastFailed && getQaConfig().infraRetryOnly;
  if (fs.existsSync(JSON_RESULTS_FILE)) {
    try {
      const initialReport = JSON.parse(fs.readFileSync(JSON_RESULTS_FILE, 'utf8')) as JsonReport;
      const plan = extractInfraRetryTargets(initialReport);

      if (plan.hasCriticalAbort) {
        criticalAborted = true;
        writeRetryLog(
          plan.criticalAbortMessages.map((m) => ({
            timestamp: new Date().toISOString(),
            event: 'critical_abort' as const,
            failureCategory: 'CRITICAL_ABORT' as const,
            message: m,
          })),
          RETRY_LOG_FILE,
        );
        console.error('\n🛑 CRITICAL ABORT detected (exit 3). Skipping retries and TCR generation.');
        exitCode = EXIT_CODE_CRITICAL_ABORT;
      } else if (infraRetryEnabled && plan.infraTargets.length > 0) {
        console.log(
          `\n♻️  Infra-only retry pass: re-running ${plan.infraTargets.length} infra-BLOCKED test(s) ` +
            `(${plan.nonRetryableFailures.length} non-retryable failure(s) untouched)...\n`,
        );
        const retryArgs = buildTargetedRetryArgs(plan.infraTargets);
        const retryEnv: NodeJS.ProcessEnv = {
          ...env,
          QA_JSON_RESULTS_FILE: RETRY_JSON_RESULTS_FILE,
        };
        if (fs.existsSync(RETRY_JSON_RESULTS_FILE)) fs.unlinkSync(RETRY_JSON_RESULTS_FILE);
        await runCommand('npx', retryArgs, retryEnv);

        if (fs.existsSync(RETRY_JSON_RESULTS_FILE)) {
          const retryReport = JSON.parse(fs.readFileSync(RETRY_JSON_RESULTS_FILE, 'utf8')) as JsonReport;
          const merged = mergePlaywrightJsonReports(initialReport, retryReport, plan.infraTargets);
          persistMergedRetryArtifacts(merged, JSON_RESULTS_FILE, RETRY_LOG_FILE);
          console.log(
            `♻️  Infra retry merged: retried=${merged.retriedCount}, recovered=${merged.recoveredCount}, remaining=${merged.stillBlockedCount} (logged in test-results/retry-log.json)`,
          );
          // Recompute exit code from authoritative merged counts
          const mergedCounts = countExecutedTestsFromJsonFile(JSON_RESULTS_FILE);
          if (mergedCounts) {
            exitCode = mergedCounts.failed === 0 && mergedCounts.testsRan > 0 ? EXIT_CODE_OK : EXIT_CODE_TEST_FAIL;
          }
        }
      }
    } catch {
      // Fall back to Pass-1 results if JSON parsing fails
    }
  }

  const counts = countExecutedTestsFromJsonFile(JSON_RESULTS_FILE);
  if (fs.existsSync(JSON_RESULTS_FILE)) {
    summarizePlaywrightJsonFile(JSON_RESULTS_FILE);
  }

  // ZERO-RUN=FAIL guard (HC-9)
  if (!criticalAborted && exitCode === 0 && counts && counts.testsRan === 0) {
    console.error('\n❌ ZERO-RUN=FAIL: 0 tests executed (skipped-only or unmatched test path).');
    exitCode = EXIT_CODE_TEST_FAIL;
  }

  let tcrSummaryPath: string | null = null;
  let tcrDocxPath: string | null = null;

  // Optional one-command TCR generation + hygiene validation (--tcr), skipped on Critical Abort (HC-8)
  if (!criticalAborted && options.tcr && fs.existsSync(JSON_RESULTS_FILE) && counts && counts.testsRan > 0) {
    const storyKey = options.jiraId || 'QA-RUN';
    const summaryFile = path.join(ROOT_DIR, 'reports', `${storyKey.replace(/[^A-Za-z0-9_-]/g, '_')}-tcr-summary.json`);
    log(`\n--- Building Word TCR (${storyKey}) ---\n`);
    const tcrExit = await runCommand('npx', ['tsx', 'cli/tcr.ts', '--', '--story', storyKey], env, options.json);
    if (tcrExit !== 0 && exitCode === 0) exitCode = tcrExit;

    if (fs.existsSync(summaryFile)) {
      tcrSummaryPath = summaryFile;
      try {
        const summary = JSON.parse(fs.readFileSync(summaryFile, 'utf8')) as { tcrPath?: string };
        if (summary.tcrPath) {
          tcrDocxPath = summary.tcrPath;
          log('\n--- Validating Sign-Off Hygiene (qa:validate-run) ---\n');
          const valExit = await runCommand(
            'npx',
            [
              'tsx',
              'cli/validate-run.ts',
              '--',
              '--tcr',
              summary.tcrPath,
              '--summary',
              summaryFile,
              '--work-dir',
              path.join(ROOT_DIR, 'test-results'),
            ],
            env,
            options.json,
          );
          if (valExit !== 0 && exitCode === 0) exitCode = valExit;
        }
      } catch {
        // ignore parse errors
      }
    }
  }

  const dfReport = formatDynamicFormsReport(
    readDynamicFormsFindings(),
    getQaConfig().dynamicFormsObjects,
  );
  if (dfReport) {
    console.log(dfReport);
  }

  const htmlReportIndex = path.join(ROOT_DIR, 'reports', 'html', 'index.html');
  const payload = buildRunJsonPayload({
    exitCode,
    jiraId: options.jiraId,
    authMode: options.e2eUrl ? 'local-preview' : authMode,
    reportMode,
    counts,
    ...(criticalAborted ? { reason: 'Critical abort detected during test execution (exit 3).' } : {}),
    reportPaths: {
      jsonResults: fs.existsSync(JSON_RESULTS_FILE) ? JSON_RESULTS_FILE : null,
      htmlReport: fs.existsSync(htmlReportIndex) ? htmlReportIndex : null,
      tcrSummary: tcrSummaryPath && fs.existsSync(tcrSummaryPath) ? tcrSummaryPath : null,
      tcrDocx: tcrDocxPath && fs.existsSync(tcrDocxPath) ? tcrDocxPath : null,
    },
  });
  persistResultFile(options.resultFile, payload);

  if (options.json) {
    console.log(JSON.stringify(payload, null, 2));
  } else if (exitCode === 0) {
    console.log('\n✅ QA run complete.');
  } else {
    console.log('\n❌ QA run finished with failures.');
  }

  if (options.jiraId && !options.json) {
    console.log(`Jira: ${options.jiraId}`);
  }

  if (!options.json) {
    console.log(`Cleanup retention: ${getQaAutoCleanupDays()} days`);
  }

  process.exit(exitCode);
}

if (require.main === module) {
  main().catch((err) => {
    console.error('Run failed:', redactError(err));
    process.exit(1);
  });
}
