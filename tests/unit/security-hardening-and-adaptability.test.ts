import { describe, it, beforeEach, afterEach } from 'node:test';
import * as assert from 'node:assert/strict';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import type { Connection } from 'jsforce';
import {
  EXIT_CODE_CRITICAL_ABORT,
  OrgGuardError,
  verifyApprovedConnectionOnce,
  verifyApprovedOrg,
  type OrgAllowlist,
} from '../../utils/org-guard';
import { assertSfPageAllowedInCurrentMode } from '../../fixtures/sf-fixtures';
import {
  isInvalidSessionError,
  isJwtMintedConnection,
  registerJwtConnectionForRevocation,
  revokeAllJwtConnections,
  revokeJwtConnection,
} from '../../utils/auth';
import { shouldRevokeJwtInTeardown } from '../../global-teardown';
import {
  assertCleanupPrefixSafe,
  buildCleanupNameField,
  cleanupByPrefix,
  cleanupManifestRecords,
  cleanupOlderThan,
  createBulkTestRecords,
  createTestRecord,
  isRecordAlreadyDeletedError,
  registerCreatedRecord,
} from '../../utils/test-data';
import { isSupportedEnglishLocale } from '../../utils/metadata-scanner';
import { createSmartRecord } from '../../utils/data-factory';
import {
  getQaBrowserChannel,
  getQaExtraReporters,
  getQaScreenshotMaskSelectors,
  resetQaConfigCache,
  shouldWriteJunitReport,
} from '../../utils/qa-config';
import { browserDisplayName, resolveBrowserChannel } from '../../utils/launch-chrome';
import { generateExcelReport } from '../../utils/excel-reporter';

const ROOT_DIR = path.resolve(__dirname, '..', '..');

const ALLOWLIST: OrgAllowlist = {
  approvedOrgIds: ['00D5g0000012345', '00D5g0000099999'],
  approvedInstanceHosts: [
    'acme--qa.sandbox.my.salesforce.com',
    'acme--uat.sandbox.my.salesforce.com',
  ],
  allowSharedSandbox: true,
};

function makeFakeConn(orgId18: string, instanceUrl: string, accessToken = 'tok_test_123'): Connection {
  return {
    instanceUrl,
    accessToken,
    query: async () => ({
      records: [
        {
          Id: orgId18,
          IsSandbox: true,
          OrganizationType: 'Enterprise Edition',
          InstanceName: 'CS123',
        },
      ],
    }),
  } as unknown as Connection;
}

describe('Org-guard persona & cross-org matching (Finding #2)', () => {
  it('passes when persona org matches expectedOrgId15', async () => {
    const conn = makeFakeConn('00D5g0000012345AAA', 'https://acme--qa.sandbox.my.salesforce.com');
    const verified = await verifyApprovedOrg(conn, 'matrix_start', {
      allowlistOverride: ALLOWLIST,
      expectedOrgId15: '00D5g0000012345',
    });
    assert.equal(verified.orgId15, '00D5g0000012345');
  });

  it('throws EXIT_CODE_CRITICAL_ABORT (3) on cross-org mismatch even when both orgs are allowlisted', async () => {
    const otherSandboxConn = makeFakeConn(
      '00D5g0000099999BBB',
      'https://acme--uat.sandbox.my.salesforce.com',
    );
    await assert.rejects(
      () =>
        verifyApprovedOrg(otherSandboxConn, 'matrix_start', {
          allowlistOverride: ALLOWLIST,
          expectedOrgId15: '00D5g0000012345',
        }),
      (err: unknown) => {
        assert.ok(err instanceof OrgGuardError);
        assert.equal(err.exitCode, EXIT_CODE_CRITICAL_ABORT);
        assert.equal(err.reason, 'org_mismatch');
        return true;
      },
    );
  });

  it('verifyApprovedConnectionOnce caches SOQL lookup per connection and still catches org_mismatch', async () => {
    const prevAllowlist = process.env.SF_QA_ALLOWLIST_JSON;
    process.env.SF_QA_ALLOWLIST_JSON = JSON.stringify(ALLOWLIST);
    try {
      let queryCalls = 0;
      const conn = {
        instanceUrl: 'https://acme--qa.sandbox.my.salesforce.com',
        query: async () => {
          queryCalls++;
          return {
            records: [{ Id: '00D5g0000012345AAA', IsSandbox: true, OrganizationType: 'Enterprise Edition' }],
          };
        },
      } as unknown as Connection;

      await verifyApprovedConnectionOnce(conn, 'startup', '00D5g0000012345');
      await verifyApprovedConnectionOnce(conn, 'matrix_start', '00D5g0000012345');
      assert.equal(queryCalls, 1);

      await assert.rejects(
        () => verifyApprovedConnectionOnce(conn, 'admin_recovery', '00D5g0000099999'),
        (err: unknown) => err instanceof OrgGuardError && err.exitCode === EXIT_CODE_CRITICAL_ABORT,
      );
    } finally {
      if (prevAllowlist === undefined) delete process.env.SF_QA_ALLOWLIST_JSON;
      else process.env.SF_QA_ALLOWLIST_JSON = prevAllowlist;
    }
  });
});

describe('Target A local LWC preview isolation (Finding #7)', () => {
  it('blocks sfPage initialization when E2E_LOCAL_URL is set', () => {
    assert.throws(
      () => assertSfPageAllowedInCurrentMode('http://localhost:3333'),
      /BLOCKED: sfPage cannot be used when E2E_LOCAL_URL is set/,
    );
  });

  it('allows sfPage initialization when E2E_LOCAL_URL is unset or empty', () => {
    assert.doesNotThrow(() => assertSfPageAllowedInCurrentMode(undefined));
    assert.doesNotThrow(() => assertSfPageAllowedInCurrentMode('   '));
  });
});

describe('Selective JWT-only token revocation (Finding #1)', () => {
  it('revokes JWT-minted connections via /services/oauth2/revoke and strictly skips sf CLI connections', async () => {
    const jwtConn = makeFakeConn('00D5g0000012345AAA', 'https://acme--qa.sandbox.my.salesforce.com', 'jwt_tok_abc');
    const cliConn = makeFakeConn('00D5g0000012345AAA', 'https://acme--qa.sandbox.my.salesforce.com', 'cli_tok_xyz');

    registerJwtConnectionForRevocation(jwtConn, 'jwt:admin@example.test');
    assert.equal(isJwtMintedConnection(jwtConn), true);
    assert.equal(isJwtMintedConnection(cliConn), false);

    const calls: Array<{ url: string; body: string }> = [];
    const fakeFetch = (async (url: string | URL | Request, init?: RequestInit) => {
      calls.push({ url: String(url), body: String(init?.body || '') });
      return { ok: true, status: 200 } as Response;
    }) as typeof fetch;

    assert.equal(await revokeJwtConnection(cliConn, fakeFetch), false);
    assert.equal(calls.length, 0);

    assert.equal(await revokeJwtConnection(jwtConn, fakeFetch), true);
    assert.equal(calls.length, 1);
    assert.equal(calls[0].url, 'https://acme--qa.sandbox.my.salesforce.com/services/oauth2/revoke');
    assert.equal(calls[0].body, 'token=jwt_tok_abc');
    assert.equal(isJwtMintedConnection(jwtConn), false);

    // Revoking again is a safe no-op
    assert.equal(await revokeAllJwtConnections(fakeFetch), 0);
  });

  it('skips teardown JWT revocation during multi-shard runs and never revokes per worker', () => {
    assert.equal(shouldRevokeJwtInTeardown({}), true);
    assert.equal(shouldRevokeJwtInTeardown({ QA_SHARD: '1/1' }), true);
    assert.equal(shouldRevokeJwtInTeardown({ QA_SHARD: '1/2' }), false);
    assert.equal(shouldRevokeJwtInTeardown({ QA_SHARD: '3/4' }), false);
    assert.equal(shouldRevokeJwtInTeardown({ QA_REVOKE_JWT_ON_TEARDOWN: 'false' }), false);

    // Regression guard: per-worker revoke must NOT exist in sf-fixtures.ts
    const fixturesSrc = fs.readFileSync(path.join(ROOT_DIR, 'fixtures', 'sf-fixtures.ts'), 'utf8');
    assert.doesNotMatch(fixturesSrc, /revokeJwtConnection/);
  });

  it('detects INVALID_SESSION_ID precisely without false-matching "401" text, retries cleanup, and retains locked records', async () => {
    assert.equal(isInvalidSessionError(new Error('INVALID_SESSION_ID: Session expired or invalid')), true);
    assert.equal(isInvalidSessionError({ statusCode: 401, message: 'Unauthorized' }), true);
    assert.equal(isInvalidSessionError(new Error('Validation failed on Suite 401')), false);
    assert.equal(isInvalidSessionError(new Error('ENTITY_IS_DELETED')), false);

    assert.equal(isRecordAlreadyDeletedError(new Error('ENTITY_IS_DELETED: entity is deleted')), true);
    assert.equal(isRecordAlreadyDeletedError({ statusCode: 404 }), true);
    assert.equal(isRecordAlreadyDeletedError(new Error('ENTITY_IS_LOCKED: unable to obtain exclusive access')), false);
    assert.equal(isRecordAlreadyDeletedError(new Error('Parent reference not found in trigger')), false);
    assert.equal(isRecordAlreadyDeletedError(new Error('Custom setting does not exist')), false);

    const manifestPath = path.join(ROOT_DIR, 'test-results', 'seeded-records.json');
    const prevManifest = fs.existsSync(manifestPath) ? fs.readFileSync(manifestPath, 'utf8') : null;
    try {
      if (fs.existsSync(manifestPath)) fs.unlinkSync(manifestPath);
      registerCreatedRecord({ id: '001000000000998AAA', objectType: 'Account', name: 'QA-LockedRec' });
      registerCreatedRecord({ id: '001000000000999AAA', objectType: 'Account', name: 'QA-RetryTest' });
      let staleCalls = 0;
      let freshCalls = 0;
      const staleConn = {
        sobject: () => ({
          del: async () => {
            staleCalls++;
            throw new Error('INVALID_SESSION_ID: Session expired or invalid');
          },
        }),
      } as unknown as Connection;
      const freshConn = {
        sobject: () => ({
          del: async (id: string) => {
            freshCalls++;
            if (id === '001000000000998AAA') {
              throw new Error('ENTITY_IS_LOCKED: unable to obtain exclusive access');
            }
            return { success: true };
          },
        }),
      } as unknown as Connection;

      const deleted = await cleanupManifestRecords(staleConn, async () => freshConn);
      assert.equal(staleCalls, 1);
      assert.equal(freshCalls, 2);
      assert.equal(deleted, 1);
      const remaining = JSON.parse(fs.readFileSync(manifestPath, 'utf8')) as Array<{ id: string }>;
      assert.deepEqual(
        remaining.map((r) => r.id),
        ['001000000000998AAA'],
      );
    } finally {
      if (prevManifest === null) {
        if (fs.existsSync(manifestPath)) fs.unlinkSync(manifestPath);
      } else {
        fs.writeFileSync(manifestPath, prevManifest);
      }
    }
  });

  it('validates supported English LanguageLocaleKey values for fail-fast precheck', () => {
    assert.equal(isSupportedEnglishLocale('en_US'), true);
    assert.equal(isSupportedEnglishLocale('en_GB'), true);
    assert.equal(isSupportedEnglishLocale('en'), true);
    assert.equal(isSupportedEnglishLocale(undefined), true);
    assert.equal(isSupportedEnglishLocale('fr'), false);
    assert.equal(isSupportedEnglishLocale('de'), false);
    assert.equal(isSupportedEnglishLocale('ja'), false);
    assert.equal(isSupportedEnglishLocale('es_MX'), false);
  });
});

describe('Read-only enforcement inside low-level write helpers (Finding #4)', () => {
  const prevReadOnly = process.env.QA_READ_ONLY;

  beforeEach(() => {
    process.env.QA_READ_ONLY = 'true';
    resetQaConfigCache();
  });

  afterEach(() => {
    if (prevReadOnly === undefined) delete process.env.QA_READ_ONLY;
    else process.env.QA_READ_ONLY = prevReadOnly;
    resetQaConfigCache();
  });

  it('blocks createTestRecord, createBulkTestRecords, and createSmartRecord in read-only mode', async () => {
    let createCalled = false;
    const conn = {
      sobject: () => ({
        describe: async () => ({ fields: [] }),
        create: async () => {
          createCalled = true;
          return { success: true, id: '001000000000001AAA' };
        },
      }),
    } as unknown as Connection;

    await assert.rejects(() => createTestRecord(conn, 'Account', { Name: 'Demo' }), /BLOCKED \(read-only mode\)/);
    await assert.rejects(
      () => createBulkTestRecords(conn, 'Account', [{ Name: 'Demo' }]),
      /BLOCKED \(read-only mode\)/,
    );
    await assert.rejects(() => createSmartRecord(conn, 'Account'), /BLOCKED \(read-only mode\)/);
    assert.equal(createCalled, false);
  });
});

describe('Scoped cleanup safety & SOQL consistency (Finding #3)', () => {
  const prevPrefix = process.env.QA_PREFIX;

  afterEach(() => {
    if (prevPrefix === undefined) delete process.env.QA_PREFIX;
    else process.env.QA_PREFIX = prevPrefix;
  });

  it('refuses default QA prefix on shared sandboxes unless forceDefaultPrefix is true', () => {
    assert.throws(
      () => assertCleanupPrefixSafe('QA', { allowSharedSandbox: true }),
      /BLOCKED \(shared sandbox\)/,
    );
    assert.doesNotThrow(() =>
      assertCleanupPrefixSafe('QA', { allowSharedSandbox: true, forceDefaultPrefix: true }),
    );
    assert.doesNotThrow(() => assertCleanupPrefixSafe('QA-TEAM1', { allowSharedSandbox: true }));
    assert.doesNotThrow(() => assertCleanupPrefixSafe('QA', { allowSharedSandbox: false }));
    assert.throws(
      () => assertCleanupPrefixSafe('QA', { allowSharedSandbox: false, requireNonDefaultPrefix: true }),
      /BLOCKED \(cleanup --all\)/,
    );
    assert.doesNotThrow(() =>
      assertCleanupPrefixSafe('QA', {
        allowSharedSandbox: false,
        requireNonDefaultPrefix: true,
        forceDefaultPrefix: true,
      }),
    );
  });

  it('maps object name fields consistently across cleanup helpers', () => {
    assert.equal(buildCleanupNameField('Case'), 'Subject');
    assert.equal(buildCleanupNameField('Contact'), 'LastName');
    assert.equal(buildCleanupNameField('Lead'), 'LastName');
    assert.equal(buildCleanupNameField('Account'), 'Name');
  });

  it('scopes cleanupByPrefix and cleanupOlderThan by CreatedById and safely quotes prefix', async () => {
    process.env.QA_PREFIX = "QA'TEAM";
    const queries: string[] = [];
    const deleted: Array<{ obj: string; ids: string[] }> = [];

    const conn = {
      query: async (soql: string) => {
        queries.push(soql);
        return { records: [{ Id: '003000000000001AAA' }] };
      },
      sobject: (obj: string) => ({
        del: async (ids: string[]) => {
          deleted.push({ obj, ids });
          return [];
        },
      }),
    } as unknown as Connection;

    const creatorId = '0055g0000012345AAA';
    await cleanupByPrefix(conn, ['Contact'], {
      allowedCreatorIds: [creatorId],
      allowSharedSandbox: true,
    });
    await cleanupOlderThan(7, conn, ['Contact', 'Case'], {
      allowedCreatorIds: [creatorId],
      allowSharedSandbox: true,
    });

    assert.equal(queries.length, 3);
    // Properly escaped quote + LastName + CreatedById IN (...)
    assert.match(queries[0], /FROM Contact WHERE LastName LIKE 'QA\\'TEAM-%' AND CreatedById IN \('0055g0000012345AAA'\)/);
    assert.match(queries[1], /FROM Contact WHERE LastName LIKE 'QA\\'TEAM-%' AND CreatedById IN \('0055g0000012345AAA'\) AND CreatedDate < /);
    assert.match(queries[2], /FROM Case WHERE Subject LIKE 'QA\\'TEAM-%' AND CreatedById IN \('0055g0000012345AAA'\) AND CreatedDate < /);
    assert.equal(deleted.length, 3);
  });

  it('fails closed (0 deletes) when no creator IDs resolve and allUsers is false', async () => {
    process.env.QA_PREFIX = 'QA-CUSTOM';
    let queryCalled = false;
    const conn = {
      query: async () => {
        queryCalled = true;
        return { records: [] };
      },
    } as unknown as Connection;

    const count = await cleanupOlderThan(7, conn, ['Account'], {
      allowedCreatorIds: [],
      allowSharedSandbox: false,
    });
    assert.equal(count, 0);
    assert.equal(queryCalled, false);
  });
});

describe('Adaptability: Edge channel, JUnit, screenshot masking & Excel smoke test', () => {
  const savedEnv: Record<string, string | undefined> = {};
  const envKeys = [
    'PLAYWRIGHT_BROWSER_CHANNEL',
    'QA_JUNIT_REPORT',
    'QA_SCREENSHOT_MASK_SELECTORS',
  ];

  beforeEach(() => {
    for (const k of envKeys) savedEnv[k] = process.env[k];
    resetQaConfigCache();
  });

  afterEach(() => {
    for (const k of envKeys) {
      if (savedEnv[k] === undefined) delete process.env[k];
      else process.env[k] = savedEnv[k];
    }
    resetQaConfigCache();
  });

  it('supports msedge browser channel, JUnit toggle, and screenshot mask selectors via env', () => {
    process.env.PLAYWRIGHT_BROWSER_CHANNEL = 'msedge';
    process.env.QA_JUNIT_REPORT = 'true';
    process.env.QA_SCREENSHOT_MASK_SELECTORS = '[data-field-id="SSN__c"], input[name="DOB"]';
    resetQaConfigCache();

    assert.equal(getQaBrowserChannel(), 'msedge');
    assert.equal(resolveBrowserChannel(), 'msedge');
    assert.equal(browserDisplayName('msedge'), 'Microsoft Edge');
    assert.equal(browserDisplayName('chrome'), 'Google Chrome');
    assert.equal(shouldWriteJunitReport(), true);
    assert.deepEqual(getQaScreenshotMaskSelectors(), ['[data-field-id="SSN__c"]', 'input[name="DOB"]']);
    assert.ok(Array.isArray(getQaExtraReporters()));
  });

  it('generates a valid Excel workbook with embedded PNG after dependency overrides', async () => {
    // 1x1 transparent PNG
    const pngBase64 =
      'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=';
    const tmpPng = path.join(os.tmpdir(), `sf-qa-smoke-${Date.now()}.png`);
    fs.writeFileSync(tmpPng, Buffer.from(pngBase64, 'base64'));
    let generatedPath = '';
    try {
      generatedPath = await generateExcelReport(
        [
          {
            tcId: 'TC-001',
            title: 'Smoke Test',
            profile: 'System Administrator',
            personaName: 'Admin',
            steps: 'Open record',
            expectedResult: 'Visible',
            actualResult: 'PASS',
            status: 'PASS',
            screenshotPath: tmpPng,
            duration: 1200,
          },
        ],
        { jiraId: 'SMOKE-UNIT', embedScreenshots: true },
      );
      assert.ok(fs.existsSync(generatedPath));
      assert.ok(fs.statSync(generatedPath).size > 2000);
    } finally {
      if (fs.existsSync(tmpPng)) fs.unlinkSync(tmpPng);
      if (generatedPath && fs.existsSync(generatedPath)) fs.unlinkSync(generatedPath);
    }
  });
});

describe('CI workflow & package.json hardening static checks (Finding #5)', () => {
  it('enforces least-privilege permissions, step-level secrets, safe env quoting, and SHA-pinned actions', () => {
    const ciYml = fs.readFileSync(path.join(ROOT_DIR, '.github', 'workflows', 'ci.yml'), 'utf8');

    assert.match(ciYml, /^permissions:\s*\n\s+contents:\s*read/m);
    assert.doesNotMatch(ciYml, /run:.*\$\{\{\s*inputs\./);
    assert.match(ciYml, /--tests "\$TEST_PATH"/);

    // Every external uses: must be pinned to a 40-char commit SHA
    const usesLines = ciYml.match(/uses:\s*[^\s]+/g) || [];
    assert.ok(usesLines.length >= 6);
    for (const line of usesLines) {
      assert.match(
        line,
        /uses:\s*[\w.-]+\/[\w.-]+@[0-9a-f]{40}$/,
        `Action is not pinned to a 40-char commit SHA: ${line}`,
      );
    }

    // Secrets must not appear in job-level env before npm ci in e2e-sandbox
    const e2eSection = ciYml.slice(ciYml.indexOf('e2e-sandbox:'), ciYml.indexOf('merge-e2e-reports:'));
    const beforeNpmCi = e2eSection.slice(0, e2eSection.indexOf('run: npm ci'));
    assert.doesNotMatch(beforeNpmCi, /secrets\./);

    // Artifact retention capped at <=7 days
    const retentions = [...ciYml.matchAll(/retention-days:\s*(\d+)/g)].map((m) => Number(m[1]));
    assert.ok(retentions.length >= 2);
    for (const days of retentions) {
      assert.ok(days <= 7, `Artifact retention ${days} exceeds 7 days`);
    }
  });

  it('hardens scratch-smoke.yml with least-privilege permissions, step-scoped Dev Hub secret, SHA pinning, and teardown delete', () => {
    const smokeYml = fs.readFileSync(path.join(ROOT_DIR, '.github', 'workflows', 'scratch-smoke.yml'), 'utf8');

    assert.match(smokeYml, /^permissions:\s*\n\s+contents:\s*read/m);
    assert.doesNotMatch(smokeYml, /run:.*\$\{\{\s*inputs\./);
    assert.match(smokeYml, /sf org delete scratch --target-org qa-smoke --no-prompt/);

    const usesLines = smokeYml.match(/uses:\s*[^\s]+/g) || [];
    assert.ok(usesLines.length >= 3);
    for (const line of usesLines) {
      assert.match(
        line,
        /uses:\s*[\w.-]+\/[\w.-]+@[0-9a-f]{40}$/,
        `Action is not pinned to a 40-char commit SHA: ${line}`,
      );
    }

    const beforeNpmCi = smokeYml.slice(0, smokeYml.indexOf('run: npm ci'));
    assert.doesNotMatch(beforeNpmCi, /secrets\./);

    const retentions = [...smokeYml.matchAll(/retention-days:\s*(\d+)/g)].map((m) => Number(m[1]));
    assert.ok(retentions.length >= 1);
    for (const days of retentions) {
      assert.ok(days <= 7, `Artifact retention ${days} exceeds 7 days`);
    }
  });

  it('keeps npm test CI-safe (no hardcoded --headed), declares jszip directly, aligns Playwright ^1.58.0, and includes SECURITY.md', () => {
    const pkg = JSON.parse(fs.readFileSync(path.join(ROOT_DIR, 'package.json'), 'utf8'));
    assert.equal(pkg.scripts.test, 'playwright test');
    assert.equal(pkg.scripts['test:headed'], 'playwright test --headed');
    assert.equal(pkg.dependencies['@playwright/test'], '^1.58.0');
    assert.ok(pkg.dependencies.jszip, 'jszip should be declared directly in dependencies');
    assert.equal(pkg.scripts.doctor, undefined);
    assert.equal(pkg.scripts.cleanup, undefined);
    assert.ok(fs.existsSync(path.join(ROOT_DIR, 'SECURITY.md')), 'SECURITY.md should exist');
  });
});
