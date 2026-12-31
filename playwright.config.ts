import { defineConfig, type PlaywrightTestConfig } from '@playwright/test';
import * as dotenv from 'dotenv';
import * as path from 'path';
import { loadPersonas, resolveSalesforceBaseUrl } from './utils/auth';
import {
  getQaAuthMode,
  getQaConfig,
  getQaEvidenceLevel,
  getQaExtraReporters,
  getQaWorkers,
  isQaHeaded,
  shouldWriteJunitReport,
} from './utils/qa-config';
import { resolveBrowserChannel } from './utils/launch-chrome';

dotenv.config({ path: path.resolve(__dirname, '.env') });

// Suppress "NO_COLOR env is ignored due to FORCE_COLOR" warning
delete process.env.NO_COLOR;

function parsePersonas(): PlaywrightTestConfig['projects'] {
  const localUrl = process.env.E2E_LOCAL_URL?.trim();
  if (localUrl) {
    return [{ name: 'lwc-local', use: { baseURL: localUrl } }];
  }

  const personas = loadPersonas();
  if (personas.length === 0) return [{ name: 'default', use: {} }];

  const baseProjects = personas.map((p) => ({
    name: p.name,
    use: {
      persona: p.name,
      profile: p.expected.profile || p.name,
      sfAlias: p.alias,
      sfUsername: p.username,
      sfUserId: p.userId,
      expectedProfile: p.expected.profile,
      expectedRole: p.expected.role,
      expectedPS: p.expected.permissionSets,
    } as any,
  }));

  if (process.env.USE_BROWSERSTACK === 'true' && process.env.BROWSERSTACK_USERNAME) {
    const bsProjects: NonNullable<PlaywrightTestConfig['projects']> = [];
    for (const bp of baseProjects) {
      bsProjects.push({
        name: `${bp.name}-chrome-cloud`,
        use: {
          ...bp.use,
          connectOptions: {
            wsEndpoint: `wss://cdp.browserstack.com/playwright?caps=${encodeURIComponent(
              JSON.stringify({
                browser: 'chrome',
                browser_version: 'latest',
                os: 'Windows',
                os_version: '11',
                'browserstack.username': process.env.BROWSERSTACK_USERNAME,
                'browserstack.accessKey': process.env.BROWSERSTACK_ACCESS_KEY,
              }),
            )}`,
          },
        },
      });
      bsProjects.push({
        name: `${bp.name}-safari-cloud`,
        use: {
          ...bp.use,
          connectOptions: {
            wsEndpoint: `wss://cdp.browserstack.com/playwright?caps=${encodeURIComponent(
              JSON.stringify({
                browser: 'playwright-webkit',
                browser_version: 'latest',
                os: 'OS X',
                os_version: 'Ventura',
                'browserstack.username': process.env.BROWSERSTACK_USERNAME,
                'browserstack.accessKey': process.env.BROWSERSTACK_ACCESS_KEY,
              }),
            )}`,
          },
        },
      });
    }
    return bsProjects;
  }

  return baseProjects;
}

const qaConfig = getQaConfig();
const evidenceLevel = getQaEvidenceLevel();
const authMode = getQaAuthMode();
const customBrowserPath = process.env.PLAYWRIGHT_CHROME_PATH?.trim();
const browserChannel = resolveBrowserChannel();
const isCi = process.env.CI?.trim().toLowerCase() === 'true' || process.env.CI === '1';
// Never record Playwright traces in CI so Cookie: sid=... headers cannot leak into uploaded artifacts
const traceMode: 'off' | 'on-first-retry' | 'retain-on-failure' | 'on' = isCi
  ? 'off'
  : ((process.env.QA_TRACE?.trim() as 'off' | 'on-first-retry' | 'retain-on-failure' | 'on' | undefined) ||
      'on-first-retry');
const effectiveWorkers = authMode === 'login-as' ? 1 : getQaWorkers();
const effectiveRetries = qaConfig.infraRetryOnly ? 0 : 1;

export default defineConfig({
  testDir: './tests',
  testIgnore: ['**/unit/**'],
  globalSetup: path.join(__dirname, 'global-setup.ts'),
  globalTeardown: path.join(__dirname, 'global-teardown.ts'),
  timeout: 120_000,

  fullyParallel: false,
  forbidOnly: true,
  retries: effectiveRetries,
  workers: effectiveWorkers,

  reporter: [
    ['list'],
    ...(process.env.QA_BLOB_REPORT === 'true'
      ? ([['blob', { outputDir: process.env.QA_BLOB_DIR || 'blob-report' }]] as const)
      : ([['html', { outputFolder: 'reports/html', open: 'never' }]] as const)),
    ['json', { outputFile: process.env.QA_JSON_RESULTS_FILE || 'test-results/playwright-results.json' }],
    ...(shouldWriteJunitReport()
      ? ([['junit', { outputFile: process.env.QA_JUNIT_RESULTS_FILE || 'test-results/junit-results.xml' }]] as const)
      : []),
    ['./reporters/rca-excel-reporter.ts', { evidenceLevel }],
    ...(getQaExtraReporters() as any[]),
  ],

  use: {
    headless: !isQaHeaded(),
    // Enterprise default: system Chrome or Microsoft Edge (`PLAYWRIGHT_BROWSER_CHANNEL=chrome|msedge`), or PLAYWRIGHT_CHROME_PATH override.
    ...(customBrowserPath
      ? { launchOptions: { executablePath: customBrowserPath } }
      : { channel: browserChannel }),
    viewport: { width: 1920, height: 1080 },
    actionTimeout: parseInt(process.env.E2E_ACTION_TIMEOUT_MS || '15000', 10),
    navigationTimeout: 60_000,
    screenshot: evidenceLevel === 'light' ? 'only-on-failure' : 'on',
    trace: traceMode,
    video: 'off',
    baseURL: resolveSalesforceBaseUrl() || undefined,
  },

  expect: {
    timeout: 15_000,
    toHaveScreenshot: {
      maxDiffPixels: parseInt(process.env.E2E_VISUAL_MAX_DIFF_PIXELS || '200', 10),
      animations: 'disabled',
    },
  } as any,

  projects: parsePersonas(),

  outputDir: 'test-results',
});
