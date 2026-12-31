import {
  test as base,
  type APIResponse,
  type BrowserContext,
  type Locator,
  type Page,
  expect as playwrightExpect,
} from '@playwright/test';
import {
  authenticateViaFrontdoorInMemory,
  getAdminConnection,
  injectSessionCookies,
  isSessionExpired,
  reauthenticatePage,
  getPersona,
  getConnection,
  type Persona,
} from '../utils/auth';
import { waitForPageReady, captureScreenshot, qaPrefix, buildSalesforceUrl } from '../utils/sf-helpers';
import { createTestRecord, registerCreatedRecord, type TestRecord } from '../utils/test-data';
import { createSmartRecord } from '../utils/data-factory';
import { installPopupHandler, dismissBlockingModals } from '../utils/popup-handler';
import {
  areQaMutationsAllowed,
  getQaAuthMode,
  isQaReadOnly,
  shouldCaptureWorkspaceScreenshots,
} from '../utils/qa-config';
import { verifyApprovedOrg } from '../utils/org-guard';
import { loginAsUser, returnToAdmin } from '../utils/login-as';
import { verifyDatabase, type FieldExpectation, type VerifyDatabaseResult } from '../utils/soql-verifier';
import { quoteSoqlString, validateApiName, validateSalesforceId } from '../utils/soql';
import { runBoxedStep } from '../utils/step-helper';
import type { Connection } from 'jsforce';

export interface MockResponseOptions {
  status?: number;
  contentType?: string;
  body: string | Record<string, unknown> | unknown[];
  headers?: Record<string, string>;
}

export interface ApiRequestOptions {
  method?: string;
  headers?: Record<string, string>;
  data?: unknown;
}

export interface SfPage {
  page: Page;
  persona: Persona;
  profile: string;
  conn: Connection;
  prefix: string;

  openRecord(objectApiName: string, recordId: string): Promise<void>;
  openNewRecord(objectApiName: string, recordTypeId?: string): Promise<void>;
  openObjectHome(objectApiName: string): Promise<void>;
  launchFlow(flowApiName: string): Promise<void>;
  createTestRecord(objectType: string, fields: Record<string, any>): Promise<TestRecord>;
  /** Required-field-aware API create (data-factory). */
  createSmartRecord(objectType: string, overrides?: Record<string, unknown>): Promise<{ id: string }>;
  /** Verify persisted Salesforce database state via active jsforce connection. */
  verifyDatabase(soql: string, expected: Record<string, FieldExpectation>): Promise<VerifyDatabaseResult>;
  /** Intercept and mock a browser network request via page.route. */
  mockRequest(urlPattern: string | RegExp, response: MockResponseOptions): Promise<void>;
  /** Execute an HTTP request via Playwright APIRequestContext. */
  apiRequest(url: string, options?: ApiRequestOptions): Promise<APIResponse>;
  /**
   * Safety-gated temporary Permission Set assignment (requires allowlisted sandbox + --allow-mutations).
   * Always revokes the PermissionSetAssignment in `finally`.
   */
  withTemporaryPermissionSet(permSetApiName: string, fn: () => Promise<void>): Promise<void>;
  screenshot(name: string, options?: { fullPage?: boolean; mask?: Locator[] }): Promise<string>;
  /** Pixel snapshot vs baseline (run with --update-snapshots to refresh). */
  visualCheck(name: string, options?: { maxDiffPixels?: number }): Promise<void>;
  /** Accessibility tree snapshot assertion (`toMatchAriaSnapshot`, Playwright v1.49+). */
  assertAriaSnapshot(target: string | Locator, expectedSnapshot: string): Promise<void>;
  /** Install Playwright Clock API (`page.clock.install`, v1.45+) for deterministic time/SLA tests. */
  installClock(options?: { time?: number | string | Date }): Promise<void>;
}

type SfFixtures = {
  sfPage: SfPage;
  /** Target A local LWC preview page (zero Salesforce auth/seeding when E2E_LOCAL_URL is set). */
  lwcPage: Page;
  profile: string;
};

type SfWorkerFixtures = {
  sfWorkerSession: {
    context: BrowserContext;
    persona: Persona;
    conn: Connection;
    authMode: 'direct' | 'login-as';
    orgId15?: string;
  };
};

/**
 * Fail-closed guard: refuse to initialize Salesforce `sfPage` sessions when
 * running Target A local LWC preview (`E2E_LOCAL_URL`), where global-setup skips org-guard.
 */
export function assertSfPageAllowedInCurrentMode(
  localUrl: string | undefined = process.env.E2E_LOCAL_URL,
): void {
  if (localUrl?.trim()) {
    throw new Error(
      `BLOCKED: sfPage cannot be used when E2E_LOCAL_URL is set (${localUrl.trim()}). Use the lwcPage fixture for Target A local LWC preview tests.`,
    );
  }
}

function resolvePersonaFromProject(testProject: any, fallbackProfile: string): Persona {
  const use = testProject?.use;
  const personaName = use?.persona || use?.profile || fallbackProfile;
  return getPersona(personaName);
}

export const test = base.extend<SfFixtures, SfWorkerFixtures>({
  profile: ['System Administrator', { option: true }],

  /**
   * Worker-scoped in-memory authenticated BrowserContext per persona.
   * Authenticates ONCE per Playwright worker (zero tokens/cookies written to disk)
   * and avoids repeating the `/lightning/page/home` cold load before every test.
   */
  sfWorkerSession: [
    async ({ browser }, use, workerInfo) => {
      assertSfPageAllowedInCurrentMode();
      const persona = resolvePersonaFromProject(workerInfo.project, 'System Administrator');
      const authMode = getQaAuthMode();
      const conn = authMode === 'login-as' ? await getAdminConnection() : await getConnection(persona);

      const expectedOrgId15 = process.env.QA_VERIFIED_ORG_ID15?.trim() || undefined;
      const verified = await verifyApprovedOrg(conn, 'matrix_start', { expectedOrgId15 });
      const orgId15 = verified.orgId15;

      const context = await browser.newContext({
        viewport: { width: 1920, height: 1080 },
        baseURL: conn.instanceUrl,
      });

      const warmPage = await context.newPage();
      try {
        if (authMode === 'login-as') {
          await authenticateViaFrontdoorInMemory(warmPage, conn);
        } else {
          await injectSessionCookies(context, warmPage, conn);
        }
      } finally {
        await warmPage.close().catch(() => {});
      }

      await use({ context, persona, conn, authMode, orgId15 });

      await context.close().catch(() => {});
    },
    { scope: 'worker' },
  ],

  lwcPage: async ({ browser }, use) => {
    const localUrl = process.env.E2E_LOCAL_URL?.trim();
    const context = await browser.newContext({
      viewport: { width: 1440, height: 900 },
      baseURL: localUrl || undefined,
    });
    const page = await context.newPage();
    try {
      if (localUrl) {
        await page.goto(localUrl, { waitUntil: 'domcontentloaded' });
      }
      await use(page);
    } finally {
      await context.close().catch(() => {});
    }
  },

  sfPage: async ({ sfWorkerSession }, use, testInfo) => {
    const { context, persona, conn, authMode, orgId15 } = sfWorkerSession;
    const page = await context.newPage();

    await installPopupHandler(page);

    // Attach structured persona & auth metadata directly to Playwright test annotations
    testInfo.annotations.push(
      { type: 'persona', description: persona.name },
      { type: 'auth-mode', description: authMode },
    );
    if (persona.expected.profile) {
      testInfo.annotations.push({ type: 'profile', description: persona.expected.profile });
    }

    let loggedInAsTarget = false;
    if (authMode === 'login-as' && persona.userId && orgId15) {
      await loginAsUser(page, {
        instanceUrl: conn.instanceUrl,
        orgId: orgId15,
        userId: persona.userId,
        displayName: persona.name,
      });
      loggedInAsTarget = true;
    }

    const originalGoto = page.goto.bind(page);
    let isReauthenticating = false;

    page.goto = async (url: string, options?: any) => {
      let result = await originalGoto(url, options);
      if (!isReauthenticating && (await isSessionExpired(page))) {
        isReauthenticating = true;
        try {
          await reauthenticatePage(page, persona);
          result = await originalGoto(url, options);
        } finally {
          isReauthenticating = false;
        }
      }
      await dismissBlockingModals(page);
      await waitForPageReady(page);
      return result;
    };

    const sfPage: SfPage = {
      page,
      persona,
      profile: persona.expected.profile || persona.name,
      conn,
      prefix: qaPrefix(),

      async openRecord(objectApiName: string, recordId: string) {
        return runBoxedStep(`Open ${objectApiName} record (${recordId})`, async () => {
          await page.goto(buildSalesforceUrl(conn.instanceUrl, `/lightning/r/${objectApiName}/${recordId}/view`), {
            waitUntil: 'domcontentloaded',
          });
        });
      },

      async openNewRecord(objectApiName: string, recordTypeId?: string) {
        return runBoxedStep(`Open new ${objectApiName} form`, async () => {
          let url = `/lightning/o/${objectApiName}/new`;
          if (recordTypeId) {
            url += `?recordTypeId=${recordTypeId}`;
          }
          await page.goto(buildSalesforceUrl(conn.instanceUrl, url), { waitUntil: 'domcontentloaded' });
        });
      },

      async openObjectHome(objectApiName: string) {
        return runBoxedStep(`Open ${objectApiName} list view`, async () => {
          await page.goto(buildSalesforceUrl(conn.instanceUrl, `/lightning/o/${objectApiName}/list`), {
            waitUntil: 'domcontentloaded',
          });
        });
      },

      async launchFlow(flowApiName: string) {
        return runBoxedStep(`Launch Flow ${flowApiName}`, async () => {
          await page.goto(buildSalesforceUrl(conn.instanceUrl, `/flow/${flowApiName}`), {
            waitUntil: 'domcontentloaded',
          });
        });
      },

      async createTestRecord(
        objectType: string,
        fields: Record<string, any>,
      ): Promise<TestRecord> {
        if (isQaReadOnly()) {
          throw new Error(
            `BLOCKED (read-only mode): createTestRecord("${objectType}") is disabled under --read-only.`,
          );
        }
        return createTestRecord(conn, objectType, fields);
      },

      async createSmartRecord(objectType: string, overrides?: Record<string, unknown>) {
        if (isQaReadOnly()) {
          throw new Error(
            `BLOCKED (read-only mode): createSmartRecord("${objectType}") is disabled under --read-only.`,
          );
        }
        const r = await createSmartRecord(conn, objectType, { fields: overrides, namePrefix: qaPrefix() });
        const name =
          (r.fields as any).Name ||
          (r.fields as any).Subject ||
          (r.fields as any).LastName ||
          r.id;
        registerCreatedRecord({
          id: r.id,
          objectType,
          name: String(name),
        });
        return { id: r.id };
      },

      async verifyDatabase(soql: string, expected: Record<string, FieldExpectation>): Promise<VerifyDatabaseResult> {
        return runBoxedStep('Verify database state via SOQL', async () => verifyDatabase(conn, soql, expected));
      },

      async mockRequest(urlPattern: string | RegExp, response: MockResponseOptions): Promise<void> {
        await page.route(urlPattern, async (route) => {
          await route.fulfill({
            status: response.status ?? 200,
            contentType: response.contentType ?? 'application/json',
            body: typeof response.body === 'string' ? response.body : JSON.stringify(response.body),
            headers: response.headers,
          });
        });
      },

      async apiRequest(url: string, options?: ApiRequestOptions): Promise<APIResponse> {
        return page.request.fetch(url, {
          method: options?.method ?? 'GET',
          headers: options?.headers,
          data: options?.data,
        });
      },

      async withTemporaryPermissionSet(permSetApiName: string, fn: () => Promise<void>): Promise<void> {
        if (!areQaMutationsAllowed()) {
          throw new Error(
            'BLOCKED: withTemporaryPermissionSet requires --allow-mutations (and --read-only must be off).',
          );
        }
        const adminConn = await getAdminConnection();
        await verifyApprovedOrg(adminConn, 'matrix_start');

        const safePs = validateApiName(permSetApiName);
        const psRes = await adminConn.query<{ Id: string }>(
          `SELECT Id FROM PermissionSet WHERE Name = ${quoteSoqlString(safePs)} LIMIT 1`,
        );
        const psId = psRes.records?.[0]?.Id;
        if (!psId) throw new Error(`PermissionSet "${safePs}" not found.`);

        let assigneeId = persona.userId;
        if (!assigneeId) {
          const uRes = await adminConn.query<{ Id: string }>(
            `SELECT Id FROM User WHERE Username = ${quoteSoqlString(persona.username)} LIMIT 1`,
          );
          assigneeId = uRes.records?.[0]?.Id;
        }
        if (!assigneeId) throw new Error(`Could not resolve User Id for persona "${persona.name}".`);

        const created = await adminConn.sobject('PermissionSetAssignment').create({
          AssigneeId: validateSalesforceId(assigneeId),
          PermissionSetId: validateSalesforceId(psId),
        });
        if (!created.success || !created.id) {
          throw new Error(`Failed to assign PermissionSet "${safePs}" to "${persona.name}".`);
        }

        try {
          await fn();
        } finally {
          await adminConn.sobject('PermissionSetAssignment').del(created.id).catch(() => {});
        }
      },

      async screenshot(name: string, options?: { fullPage?: boolean; mask?: Locator[] }): Promise<string> {
        if (!shouldCaptureWorkspaceScreenshots()) {
          return '';
        }
        const subfolder = testInfo.project.name || persona.name;
        const shotPath = await captureScreenshot(page, name, subfolder, options);
        if (shotPath) {
          await testInfo
            .attach(`screenshot:${name}`, { path: shotPath, contentType: 'image/png' })
            .catch(() => {});
        }
        return shotPath;
      },

      async visualCheck(name: string, options?: { maxDiffPixels?: number }) {
        await playwrightExpect(page).toHaveScreenshot(`${name}.png`, {
          fullPage: false,
          maxDiffPixels: options?.maxDiffPixels ?? 200,
        });
      },

      async assertAriaSnapshot(target: string | Locator, expectedSnapshot: string): Promise<void> {
        return runBoxedStep('Assert ARIA accessibility snapshot', async () => {
          const locator = typeof target === 'string' ? page.locator(target).first() : target;
          await playwrightExpect(locator).toMatchAriaSnapshot(expectedSnapshot);
        });
      },

      async installClock(options?: { time?: number | string | Date }): Promise<void> {
        return runBoxedStep('Install deterministic Playwright Clock', async () => {
          await page.clock.install(options);
        });
      },
    };

    try {
      await use(sfPage);
    } finally {
      try {
        if (shouldCaptureWorkspaceScreenshots()) {
          const testStatus = testInfo.status || 'unknown';
          const finalPath = await captureScreenshot(
            page,
            `${testInfo.title.replace(/[^a-zA-Z0-9]/g, '_')}_final_${testStatus}`,
            testInfo.project.name || persona.name,
          );
          if (finalPath) {
            await testInfo
              .attach('screenshot:final', { path: finalPath, contentType: 'image/png' })
              .catch(() => {});
          }
        }
      } catch {
        // page may have closed
      }
      if (loggedInAsTarget) {
        await returnToAdmin(page).catch(() => {});
      }
      await page.close().catch(() => {});
    }
  },
});

export { expect } from '@playwright/test';
