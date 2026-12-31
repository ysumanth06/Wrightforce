import { describe, it } from 'node:test';
import * as assert from 'node:assert/strict';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import {
  EXIT_CODE_CONFIG_OR_ALLOWLIST,
  EXIT_CODE_PRODUCTION_BLOCKED,
  isLoopbackUrl,
  loadAllowlist,
  looksLikeProduction,
  matchAllowlist,
  normalizeHost,
  normalizeOrgId,
  OrgGuardError,
  verifyApprovedOrg,
} from '../../utils/org-guard';
import { containsSecretPattern, redactError, redactSecrets, safeUrl } from '../../utils/redact';
import { assertPositivePageAnchor, detectAccessMarker } from '../../utils/baseline-assertions';
import { countExecutedTestsFromReport } from '../../utils/playwright-result-summary';
import { lintSpecSources } from '../../cli/validate';
import { resolveJwtPrivateKey } from '../../utils/auth';
import { parseRunArgs } from '../../cli/run';

describe('Phase 1 PNB — Org Guard & Fail-Closed Allowlist (HC-1)', () => {
  it('[POS-01] normalizes 18-char & 15-char Org IDs and hosts, and approves allowlisted sandbox', async () => {
    assert.equal(normalizeOrgId('00D5e000001aBcDEAQ'), '00D5e000001aBcD');
    assert.equal(normalizeOrgId('00D5e000001aBcD'), '00D5e000001aBcD');
    assert.equal(normalizeHost('HTTPS://Acme--QA.Sandbox.My.Salesforce.com/lightning/home'), 'acme--qa.sandbox.my.salesforce.com');
    assert.equal(looksLikeProduction('https://acme--qa.sandbox.my.salesforce.com', true), false);

    const allowlist = {
      approvedOrgIds: ['00D5e000001aBcD'],
      approvedInstanceHosts: ['acme--qa.sandbox.my.salesforce.com'],
    };
    const m = matchAllowlist('00D5e000001aBcDEAQ', 'https://acme--qa.sandbox.my.salesforce.com', allowlist);
    assert.deepEqual(m, { idMatch: true, hostMatch: true, matched: true, emptyAllowlist: false });

    const fakeConn = {
      instanceUrl: 'https://acme--qa.sandbox.my.salesforce.com',
      query: async () => ({
        records: [{ Id: '00D5e000001aBcDEAQ', IsSandbox: true, InstanceName: 'CS12' }],
      }),
    } as any;
    const verified = await verifyApprovedOrg(fakeConn, 'startup', allowlist);
    assert.equal(verified.orgId15, '00D5e000001aBcD');
    assert.equal(verified.isSandbox, true);
  });

  it('[NEG-01] hard-blocks Production org with exit 4 even if mistakenly listed in allowlist', async () => {
    assert.equal(looksLikeProduction('https://acme.my.salesforce.com', false), true);
    assert.equal(looksLikeProduction('https://login.salesforce.com', undefined), true);
    assert.equal(looksLikeProduction('https://na139.salesforce.com', undefined), true);

    const allowlist = {
      approvedOrgIds: ['00D5e000001PROD'],
      approvedInstanceHosts: ['acme.my.salesforce.com'],
    };
    const fakeProdConn = {
      instanceUrl: 'https://acme.my.salesforce.com',
      query: async () => ({
        records: [{ Id: '00D5e000001PRODEAQ', IsSandbox: false, InstanceName: 'NA139' }],
      }),
    } as any;

    await assert.rejects(
      () => verifyApprovedOrg(fakeProdConn, 'startup', allowlist),
      (err: unknown) =>
        err instanceof OrgGuardError &&
        err.exitCode === EXIT_CODE_PRODUCTION_BLOCKED &&
        err.reason === 'production_blocked',
    );
  });

  it('[NEG-02] fails closed with exit 2 on empty allowlist, placeholder-only allowlist, or mismatch', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sf-qa-allowlist-'));
    const file = path.join(tmpDir, 'allowlist.json');
    fs.writeFileSync(
      file,
      JSON.stringify({
        approvedOrgIds: ['00D000000000000', 'XXXX'],
        approvedInstanceHosts: ['company--qa.sandbox.my.salesforce.com', 'example.invalid'],
      }),
    );
    const loaded = loadAllowlist(file);
    assert.equal(loaded.approvedOrgIds.length, 0);
    assert.equal(loaded.approvedInstanceHosts.length, 0);

    const fakeSandbox = {
      instanceUrl: 'https://acme--qa.sandbox.my.salesforce.com',
      query: async () => ({ records: [{ Id: '00D5e000001aBcDEAQ', IsSandbox: true }] }),
    } as any;

    await assert.rejects(
      () => verifyApprovedOrg(fakeSandbox, 'precheck', loaded),
      (err: unknown) =>
        err instanceof OrgGuardError &&
        err.exitCode === EXIT_CODE_CONFIG_OR_ALLOWLIST &&
        err.reason === 'allowlist_empty',
    );

    // Partial mismatch when both IDs and hosts are populated must fail closed
    const partialAllowlist = {
      approvedOrgIds: ['00D5e000001aBcD'],
      approvedInstanceHosts: ['other--qa.sandbox.my.salesforce.com'],
    };
    await assert.rejects(
      () => verifyApprovedOrg(fakeSandbox, 'precheck', partialAllowlist),
      (err: unknown) =>
        err instanceof OrgGuardError &&
        err.exitCode === EXIT_CODE_CONFIG_OR_ALLOWLIST &&
        err.reason === 'org_not_allowlisted',
    );
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it('[BLK-01] boundary checks: invalid Org IDs, query failures, and loopback allowlist', async () => {
    assert.throws(() => normalizeOrgId('short'), OrgGuardError);
    assert.throws(() => normalizeOrgId("00D' OR 1=1"), OrgGuardError);

    const failingConn = {
      instanceUrl: 'https://acme--qa.sandbox.my.salesforce.com',
      query: async () => {
        throw new Error('INVALID_SESSION_ID sid=00D5e000001aBcD!AQEAQ123456789012345678901234567890');
      },
    } as any;
    await assert.rejects(
      () => verifyApprovedOrg(failingConn, 'startup'),
      (err: unknown) =>
        err instanceof OrgGuardError &&
        err.exitCode === EXIT_CODE_PRODUCTION_BLOCKED &&
        !err.message.includes('AQEAQ12345678901234567890'),
    );

    assert.equal(isLoopbackUrl('http://localhost:3333'), true);
    assert.equal(isLoopbackUrl('http://127.0.0.1:8080/lwc'), true);
    assert.equal(isLoopbackUrl('https://acme.my.salesforce.com'), false);
    assert.equal(isLoopbackUrl('file:///etc/passwd'), false);
    assert.equal(isLoopbackUrl('not-a-url'), false);
  });

  it('[POS-03] allows Developer Edition orgs when allowlisted, while blocking Enterprise Prod orgs even if allowlisted', async () => {
    const devEdAllowlist = {
      approvedOrgIds: ['00D5e000001dEvE'],
      approvedInstanceHosts: ['sample-dev-ed.my.salesforce.com'],
    };
    const devEdConn = {
      instanceUrl: 'https://sample-dev-ed.my.salesforce.com',
      query: async () => ({
        records: [{ Id: '00D5e000001dEvEUA4', IsSandbox: false, OrganizationType: 'Developer Edition' }],
      }),
    } as any;
    const verified = await verifyApprovedOrg(devEdConn, 'verify', devEdAllowlist);
    assert.equal(verified.organizationType, 'Developer Edition');

    // Unallowlisted Developer Edition still fails closed with exit 2
    await assert.rejects(
      () => verifyApprovedOrg(devEdConn, 'verify', { approvedOrgIds: [], approvedInstanceHosts: [] }),
      (err: unknown) => err instanceof OrgGuardError && err.exitCode === EXIT_CODE_CONFIG_OR_ALLOWLIST,
    );

    // Enterprise Edition Production with IsSandbox=false is ALWAYS blocked with exit 4
    const prodEnterpriseConn = {
      instanceUrl: 'https://sample-dev-ed.my.salesforce.com',
      query: async () => ({
        records: [{ Id: '00D5e000001dEvEUA4', IsSandbox: false, OrganizationType: 'Enterprise Edition' }],
      }),
    } as any;
    await assert.rejects(
      () => verifyApprovedOrg(prodEnterpriseConn, 'verify', devEdAllowlist),
      (err: unknown) => err instanceof OrgGuardError && err.exitCode === EXIT_CODE_PRODUCTION_BLOCKED,
    );
  });
});

describe('Phase 1 PNB — Secret Redactor & URL Sanitizer (HC-2)', () => {
  it('[POS-01] scrubs frontdoor URLs, sid tokens, JSON tokens, Bearer headers, and PEM keys', () => {
    const dirty = [
      'Failed loading https://acme--qa.sandbox.my.salesforce.com/secur/frontdoor.jsp?sid=00D5e000001aBcD!AQEAQ987654321098765432109876543210',
      'Bare token: 00D5e000001aBcD!AQEAQ111111111122222222223333333333',
      '{"accessToken": "secret-tok-12345", "instanceUrl": "https://acme--qa.sandbox.my.salesforce.com"}',
      'Authorization: Bearer abcdefghijklmnopqrstuvwxyz123456',
      '-----BEGIN PRIVATE KEY-----\nMIIEvgIBADANBg\n-----END PRIVATE KEY-----',
    ].join('\n');

    assert.equal(containsSecretPattern(dirty), true);
    const cleaned = redactSecrets(dirty);
    assert.equal(containsSecretPattern(cleaned), false);
    assert.ok(!cleaned.includes('frontdoor.jsp'));
    assert.ok(!cleaned.includes('AQEAQ9876543210'));
    assert.ok(!cleaned.includes('AQEAQ1111111111'));
    assert.ok(!cleaned.includes('secret-tok-12345'));
    assert.ok(!cleaned.includes('MIIEvgIBADANBg'));
  });

  it('[NEG-01] safeUrl strips query/fragment and redacts frontdoor URLs', () => {
    assert.equal(
      safeUrl('https://acme--qa.sandbox.my.salesforce.com/lightning/r/Account/001xx000003DGbY/view?tab=details#top'),
      'https://acme--qa.sandbox.my.salesforce.com/lightning/r/Account/001xx000003DGbY/view',
    );
    assert.equal(
      safeUrl('https://acme--qa.sandbox.my.salesforce.com/secur/frontdoor.jsp?sid=secret'),
      '[REDACTED_AUTH_URL]',
    );
  });

  it('[BLK-01] boundary: empty strings, benign messages, and redactError on non-Error values', () => {
    assert.equal(redactSecrets(''), '');
    assert.equal(containsSecretPattern('Normal assertion failure: Expected field "Phone" to be visible'), false);
    assert.equal(redactError(new Error('access_token=mysecretvalue12345')), 'access_token=[REDACTED]');
    assert.equal(redactError(null), '');
  });
});

describe('Phase 1 PNB — Positive Anchor & Access Markers (HC-4)', () => {
  it('[POS-01] distinguishes hard access markers from soft transient markers', () => {
    assert.equal(detectAccessMarker('Insufficient Privileges to view this record').kind, 'hard');
    assert.equal(detectAccessMarker('Page not found').kind, 'hard');
    assert.equal(detectAccessMarker('Data Not Available').kind, 'soft');
    assert.equal(detectAccessMarker('Account Details: Acme Corp').kind, 'none');
  });

  it('[NEG-01] assertPositivePageAnchor rejects blank shells, hard denials, and soft markers', async () => {
    const makeFakePage = (anchorVisible: boolean, bodyText: string) =>
      ({
        locator: () => ({
          first: () => ({
            waitFor: async () => {
              if (!anchorVisible) throw new Error('timeout');
            },
          }),
        }),
        textContent: async () => bodyText,
      }) as any;

    await assert.doesNotReject(() => assertPositivePageAnchor(makeFakePage(true, 'Account'), 'record', 100));
    await assert.rejects(
      () => assertPositivePageAnchor(makeFakePage(false, 'Insufficient Privileges'), 'record', 100),
      /HARD_ACCESS_DENIAL/,
    );
    await assert.rejects(
      () => assertPositivePageAnchor(makeFakePage(false, 'Data Not Available'), 'record', 100),
      /SOFT_MARKER_FALSE_BLOCK/,
    );
    await assert.rejects(
      () => assertPositivePageAnchor(makeFakePage(false, ''), 'record', 100),
      /RECORD_NOT_RENDERED/,
    );
  });
});

describe('Phase 1 PNB — ZERO-RUN=FAIL, Spec Hygiene Lint & Zero-File JWT (HC-9)', () => {
  it('[POS-01] counts executed tests accurately and detects 0-run (skipped-only) suites', () => {
    const normal = countExecutedTestsFromReport({
      suites: [
        {
          title: 'Account',
          specs: [
            { title: 't1', tests: [{ results: [{ status: 'passed' }] }] },
            { title: 't2', tests: [{ results: [{ status: 'failed' }] }] },
            { title: 't3', tests: [{ results: [{ status: 'skipped' }] }] },
          ],
        },
      ],
    });
    assert.deepEqual(normal, { testsRan: 2, passed: 1, failed: 1, skipped: 1 });

    const skippedOnly = countExecutedTestsFromReport({
      suites: [{ title: 'Empty', specs: [{ title: 's1', tests: [{ results: [{ status: 'skipped' }] }] }] }],
    });
    assert.equal(skippedOnly.testsRan, 0);
    assert.equal(skippedOnly.skipped, 1);
  });

  it('[NEG-01] lintSpecSources flags test.skip, test.fixme, waitForTimeout, and assertion-free tests', () => {
    const badSpec = `
      test('bad skip', async ({ sfPage }) => {
        test.skip(true, 'hiding failure');
        await sfPage.page.waitForTimeout(2000);
      });
      test('empty body', async ({ sfPage }) => {
        await sfPage.openObjectHome('Account');
      });
    `;
    const issues = lintSpecSources([{ filePath: 'tests/custom/bad.spec.ts', content: badSpec }]);
    assert.ok(issues.some((i) => i.message.includes('test.skip')));
    assert.ok(issues.some((i) => i.message.includes('waitForTimeout')));
    assert.ok(issues.some((i) => i.message.includes('no assertions')));
  });

  it('[BLK-01] lintSpecSources allows clean specs, commented mentions, and qa-allow-skip annotations', () => {
    const cleanSpec = `
      // Do not use waitForTimeout
      test('clean test', async ({ sfPage }) => {
        // qa-allow-skip: sandbox feature toggle disabled
        test.skip(false, 'toggle');
        await expect(sfPage.page.locator('c-app')).toBeVisible();
      });
    `;
    const issues = lintSpecSources([{ filePath: 'tests/custom/clean.spec.ts', content: cleanSpec }]);
    assert.equal(issues.length, 0);
  });

  it('[POS-02] resolveJwtPrivateKey reads E2E_JWT_KEY_STRING with escaped newlines and parseRunArgs parses v2 flags', () => {
    const prev = process.env.E2E_JWT_KEY_STRING;
    process.env.E2E_JWT_KEY_STRING = '-----BEGIN KEY-----\\nLINE2\\n-----END KEY-----';
    try {
      const key = resolveJwtPrivateKey({ clientId: 'c', keyFile: '/nonexistent', instanceUrl: 'https://x' });
      assert.equal(key, '-----BEGIN KEY-----\nLINE2\n-----END KEY-----');
    } finally {
      if (prev === undefined) delete process.env.E2E_JWT_KEY_STRING;
      else process.env.E2E_JWT_KEY_STRING = prev;
    }

    const parsed = parseRunArgs([
      '--auth-mode',
      'login-as',
      '--read-only',
      '--report-all',
      '--e2e-url',
      'http://localhost:3333',
      '--json',
    ]);
    assert.equal(parsed.authMode, 'login-as');
    assert.equal(parsed.readOnly, true);
    assert.equal(parsed.reportAll, true);
    assert.equal(parsed.e2eUrl, 'http://localhost:3333');
    assert.equal(parsed.json, true);
  });
});
