/**
 * Safe Playwright Recorder & Converter CLI (`npm run qa:record` / `npm run qa:convert`).
 *
 * Security invariants (HC-1, HC-2, HC-6):
 * - Always runs fail-closed `verifyApprovedOrg(conn, 'record')` before opening a browser.
 * - Authenticates strictly IN MEMORY via `injectSessionCookies` (NEVER passes frontdoor URL
 *   or session token on process CLI arguments or with `shell: true`).
 * - Optional `--login-as-user-id` + `--login-as-name` verifies Test user name and HC-9 identity gate.
 */

import * as dotenv from 'dotenv';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
dotenv.config({ path: path.resolve(__dirname, '..', '.env') });

import {
  authenticateViaFrontdoorInMemory,
  getAdminConnection,
  getConnection,
  getPersona,
  injectSessionCookies,
} from '../utils/auth';
import { launchGoogleChromeOnly } from '../utils/launch-chrome';
import { loginAsUser } from '../utils/login-as';
import {
  EXIT_CODE_CONFIG_OR_ALLOWLIST,
  isLoopbackUrl,
  OrgGuardError,
  verifyApprovedOrg,
} from '../utils/org-guard';
import { convertCodegenRecording } from '../utils/codegen-converter';
import { buildSalesforceUrl } from '../utils/sf-helpers';
import { redactError } from '../utils/redact';

export interface RecordCliArgs {
  convertMode: boolean;
  inputFile?: string;
  stdin: boolean;
  outFile?: string;
  testName?: string;
  persona?: string;
  loginAsUserId?: string;
  loginAsName?: string;
  startPath: string;
  e2eUrl?: string;
}

export function parseRecordArgs(argv: readonly string[]): RecordCliArgs {
  const out: RecordCliArgs = {
    convertMode: false,
    stdin: false,
    startPath: '/lightning/page/home',
  };

  for (let i = 0; i < argv.length; i++) {
    switch (argv[i]) {
      case '--convert':
        out.convertMode = true;
        break;
      case '--input':
      case '--recording':
        out.inputFile = argv[++i];
        break;
      case '--stdin':
        out.stdin = true;
        break;
      case '--out':
        out.outFile = argv[++i];
        break;
      case '--name':
        out.testName = argv[++i];
        break;
      case '--persona':
        out.persona = argv[++i];
        break;
      case '--login-as-user-id':
      case '--user-id':
        out.loginAsUserId = argv[++i];
        break;
      case '--login-as-name':
      case '--user-name':
        out.loginAsName = argv[++i];
        break;
      case '--start-path':
        out.startPath = argv[++i] || '/lightning/page/home';
        break;
      case '--e2e-url':
        out.e2eUrl = argv[++i];
        break;
    }
  }
  return out;
}

async function readStdinText(): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const chunk of process.stdin) {
    chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk)));
  }
  return Buffer.concat(chunks).toString('utf8');
}

async function runConvert(args: RecordCliArgs): Promise<void> {
  const useStdin = args.stdin || args.inputFile === '-';
  if (!useStdin && (!args.inputFile || !fs.existsSync(args.inputFile))) {
    console.error(
      'Usage: npm run qa:convert -- (--input <recorded.ts> | --stdin) [--out tests/custom/recorded.spec.ts] [--name "Test Name"]',
    );
    process.exit(EXIT_CODE_CONFIG_OR_ALLOWLIST);
  }
  const raw = useStdin ? await readStdinText() : fs.readFileSync(args.inputFile!, 'utf8');
  const defaultName = useStdin
    ? 'Recorded QA Verification'
    : path.basename(args.inputFile!, path.extname(args.inputFile!));
  const converted = convertCodegenRecording(raw, args.testName || defaultName);

  console.log(`Converted ${converted.assertions.length} read-only assertion(s); quarantined ${converted.reviewMutations.length} mutation(s) for review.`);
  if (args.outFile) {
    const outPath = path.resolve(args.outFile);
    fs.mkdirSync(path.dirname(outPath), { recursive: true });
    fs.writeFileSync(outPath, converted.specCode, 'utf8');
    console.log(`✅ Wrote converted spec: ${outPath}`);
  } else {
    console.log('\n' + converted.specCode);
  }
}

export interface AutoCaptureResult {
  mode: 'auto-capture' | 'inspector-fallback';
  outputPath?: string;
  assertionsCount?: number;
  quarantinedMutationsCount?: number;
}

/**
 * Automatically capture a Playwright recording straight into a converted `sfPage` TypeScript spec
 * when `--out` is provided, using Playwright's internal `context._enableRecorder({ outputFile })`
 * (the exact same mechanism used by `playwright codegen`, but running on our in-memory authenticated
 * context with zero cookies on disk and zero login clicks recorded).
 *
 * Gracefully falls back to `page.pause()` Inspector if `--out` is omitted or if a future Playwright
 * release renames `_enableRecorder`.
 */
export async function recordAndAutoConvert(options: {
  context: {
    _enableRecorder?: (params: Record<string, unknown>) => Promise<void>;
    waitForEvent?: (event: 'close') => Promise<unknown>;
  };
  page: {
    pause: () => Promise<void>;
    waitForEvent?: (event: 'close') => Promise<unknown>;
    isClosed?: () => boolean;
  };
  outFile?: string;
  testName?: string;
  tmpDir?: string;
}): Promise<AutoCaptureResult> {
  const { context, page, outFile, testName } = options;

  if (outFile && typeof context._enableRecorder === 'function') {
    const scratchDir = options.tmpDir || fs.mkdtempSync(path.join(os.tmpdir(), 'sf-qa-record-'));
    const ownsScratch = !options.tmpDir;
    const rawTempPath = path.join(scratchDir, 'raw-codegen.ts');

    try {
      await context._enableRecorder({
        language: 'playwright-test',
        mode: 'recording',
        outputFile: rawTempPath,
        handleSIGINT: false,
      });

      console.log(`🎥 Recording live (auto-capture enabled). Click assertions in Salesforce, then close the browser window to save -> ${outFile}`);
      if (typeof page.waitForEvent === 'function' && !page.isClosed?.()) {
        await page.waitForEvent('close').catch(() => {});
      }

      const raw = fs.existsSync(rawTempPath) ? fs.readFileSync(rawTempPath, 'utf8') : '';
      const defaultName = path.basename(outFile).replace(/\.spec\.ts$/i, '').replace(/\.ts$/i, '');
      const converted = convertCodegenRecording(raw, testName || defaultName);

      const resolvedOut = path.resolve(outFile);
      fs.mkdirSync(path.dirname(resolvedOut), { recursive: true });
      fs.writeFileSync(resolvedOut, converted.specCode, 'utf8');

      console.log(
        `✅ Auto-saved converted spec: ${resolvedOut} (${converted.assertions.length} assertion(s), ${converted.reviewMutations.length} quarantined mutation(s))`,
      );
      return {
        mode: 'auto-capture',
        outputPath: resolvedOut,
        assertionsCount: converted.assertions.length,
        quarantinedMutationsCount: converted.reviewMutations.length,
      };
    } catch (err) {
      console.warn(
        `[qa:record] Auto-capture recorder unavailable (${redactError(err)}); falling back to Playwright Inspector.`,
      );
    } finally {
      if (ownsScratch) {
        fs.rmSync(scratchDir, { recursive: true, force: true });
      }
    }
  }

  console.log(
    '🎥 Opening Playwright Inspector (`page.pause()`). Click Record/Assert, Copy code, then run `pbpaste | npm run qa:convert -- --stdin --out tests/custom/recorded.spec.ts` (or `--input file.ts`).',
  );
  await page.pause();
  return { mode: 'inspector-fallback' };
}

async function runRecord(args: RecordCliArgs): Promise<void> {
  if (args.e2eUrl) {
    if (!isLoopbackUrl(args.e2eUrl)) {
      console.error(`❌ --e2e-url must be localhost/loopback (received: ${args.e2eUrl}).`);
      process.exit(EXIT_CODE_CONFIG_OR_ALLOWLIST);
    }
    const browser = await launchGoogleChromeOnly({ headless: false });
    const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, acceptDownloads: false });
    const page = await context.newPage();
    try {
      await page.goto(args.e2eUrl, { waitUntil: 'domcontentloaded' });
      await recordAndAutoConvert({
        context: context as any,
        page,
        outFile: args.outFile,
        testName: args.testName,
      });
    } finally {
      await context.close().catch(() => {});
      await browser.close().catch(() => {});
    }
    return;
  }

  const conn = args.persona ? await getConnection(getPersona(args.persona)) : await getAdminConnection();
  const verified = await verifyApprovedOrg(conn, 'record');
  console.log(`✅ Org guard verified approved sandbox (${verified.instanceHost})`);

  const browser = await launchGoogleChromeOnly({ headless: false });
  const context = await browser.newContext({
    viewport: { width: 1440, height: 900 },
    acceptDownloads: false,
  });
  const page = await context.newPage();

  try {
    // Strictly in-memory session injection (zero CLI tokens, zero storageState files)
    if (args.loginAsUserId && args.loginAsName) {
      // Login As requires full web session cookies (sid_Client / oid) via in-memory frontdoor bootstrap
      await authenticateViaFrontdoorInMemory(page, conn);
      await loginAsUser(page, {
        instanceUrl: conn.instanceUrl,
        orgId: verified.orgId15,
        userId: args.loginAsUserId,
        displayName: args.loginAsName,
        targetPath: args.startPath,
      });
      console.log(`✅ Identity gate confirmed Login As "${args.loginAsName}".`);
    } else {
      await injectSessionCookies(context, page, conn);
      if (args.startPath && args.startPath !== '/lightning/page/home') {
        await page.goto(buildSalesforceUrl(conn.instanceUrl, args.startPath), { waitUntil: 'domcontentloaded' });
      }
    }

    await recordAndAutoConvert({
      context: context as any,
      page,
      outFile: args.outFile,
      testName: args.testName,
    });
  } finally {
    await context.close().catch(() => {});
    await browser.close().catch(() => {});
  }
}

async function main(): Promise<void> {
  const args = parseRecordArgs(process.argv.slice(2));
  if (args.convertMode) {
    await runConvert(args);
    return;
  }
  await runRecord(args);
}

if (require.main === module) {
  main().catch((err) => {
    if (err instanceof OrgGuardError) {
      console.error(`❌ ${err.message}`);
      process.exit(err.exitCode);
    }
    console.error(`Recorder failed: ${redactError(err)}`);
    process.exit(1);
  });
}
