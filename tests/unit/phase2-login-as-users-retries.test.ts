import { describe, it } from 'node:test';
import * as assert from 'node:assert/strict';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import {
  assertTestUserName,
  buildLoginAsUrl,
  CriticalAbortError,
  loginAsUser,
  LoginAsError,
  loginBannerMatches,
  returnToAdmin,
  verifyLoginAsIdentity,
} from '../../utils/login-as';
import {
  buildAccessPathKey,
  discoverTestUsers,
  enforceSoftCap,
  queryUserRecordAccess,
  selectUsersByAccessPath,
  SoftCapError,
} from '../../utils/user-discovery';
import {
  buildMatrixRow,
  consolidateCaseResult,
  formatConciseCaption,
  isInfraRetryable,
  isRowInfraRetryEligible,
  mergeRetryRows,
  recountTotals,
  type MatrixRow,
} from '../../utils/result-classifier';
import { classifyFailure } from '../../utils/failure-analyzer';
import { readRetryLog, writeRetryLog } from '../../utils/retry-log';
import { getOrSeedRecord } from '../../utils/seeded-registry';
import { resetQaConfigCache } from '../../utils/qa-config';

describe('Phase 2 PNB — Serial Admin Login As & Exact-Name Identity Gate (HC-6, HC-9)', () => {
  it('[POS-01] validates Test user names, builds servlet.su URL, and matches exact banner text', () => {
    assert.doesNotThrow(() => assertTestUserName('Jane Test User'));
    const url = buildLoginAsUrl(
      'https://acme--qa.sandbox.my.salesforce.com/',
      '00D5e000001aBcDEAQ',
      '0055e000001uSr1EAE',
      '/lightning/r/Account/0015e000001aCc1EAE/view',
    );
    assert.ok(url.startsWith('https://acme--qa.sandbox.my.salesforce.com/servlet/servlet.su?'));
    assert.ok(url.includes('oid=00D5e000001aBcD'));
    assert.ok(url.includes('suorgadminid=0055e000001uSr1EAE'));

    assert.equal(loginBannerMatches('Logged in as Test User (test.user@acme.qa) | Log out as Test User', 'Test User'), true);
    assert.equal(loginBannerMatches('Log out as Test User.', 'Test User'), true);
  });

  it('[NEG-01] rejects non-Test users and prevents prefix collisions ("Test User" vs "Test User Two")', () => {
    assert.throws(() => assertTestUserName('Jane Smith'), LoginAsError);
    assert.throws(() => assertTestUserName(''), LoginAsError);
    assert.throws(() => buildLoginAsUrl('https://x.my.salesforce.com', '00D5e000001aBcD', 'bad-id'), LoginAsError);

    // Crucial HC-9 boundary: prefix must NOT match longer display name
    assert.equal(loginBannerMatches('Logged in as Test User Two', 'Test User'), false);
    assert.equal(loginBannerMatches('Log out as Test User Two', 'Test User'), false);
    assert.equal(loginBannerMatches('Welcome to Salesforce', 'Test User'), false);
  });

  it('[POS-02] loginAsUser retries ERR_ABORTED up to 3x and passes identity gate', async () => {
    let attempts = 0;
    const fakePage = {
      goto: async () => {
        attempts++;
        if (attempts < 3) throw new Error('net::ERR_ABORTED');
      },
      locator: () => ({
        first: () => ({
          isVisible: async () => true,
          textContent: async () => 'Logged in as Test Sales Rep (rep@acme.qa)',
        }),
      }),
      getByText: () => ({ first: () => ({ isVisible: async () => false, textContent: async () => '' }) }),
      textContent: async () => '',
    } as any;

    await assert.doesNotReject(() =>
      loginAsUser(fakePage, {
        instanceUrl: 'https://acme--qa.sandbox.my.salesforce.com',
        orgId: '00D5e000001aBcDEAQ',
        userId: '0055e000001uSr1EAE',
        displayName: 'Test Sales Rep',
        settleAttempts: 1,
        settleDelayMs: 0,
      }),
    );
    assert.equal(attempts, 3);
  });

  it('[NEG-02] loginAsUser fails identity gate on wrong user and returnToAdmin throws when banner persists', async () => {
    const wrongUserPage = {
      goto: async () => {},
      locator: () => ({
        first: () => ({
          isVisible: async () => true,
          textContent: async () => 'Logged in as Test Sales Rep Two',
        }),
      }),
      getByText: () => ({ first: () => ({ isVisible: async () => false, textContent: async () => '' }) }),
      textContent: async () => 'Logged in as Test Sales Rep Two',
    } as any;

    const ok = await verifyLoginAsIdentity(wrongUserPage, 'Test Sales Rep', 1, 0);
    assert.equal(ok, false);

    await assert.rejects(
      () =>
        loginAsUser(wrongUserPage, {
          instanceUrl: 'https://acme--qa.sandbox.my.salesforce.com',
          orgId: '00D5e000001aBcD',
          userId: '0055e000001uSr1EAE',
          displayName: 'Test Sales Rep',
          settleAttempts: 1,
          settleDelayMs: 0,
        }),
      (err: unknown) => err instanceof LoginAsError && err.failureClass === 'identity_gate',
    );

    // returnToAdmin happy path
    let loggedOut = false;
    const restoreOkPage = {
      locator: () => ({
        first: () => ({
          isVisible: async () => !loggedOut,
          click: async () => {
            loggedOut = true;
          },
        }),
      }),
      getByText: () => ({ first: () => ({ isVisible: async () => false }) }),
      textContent: async () => (loggedOut ? 'Home' : 'Logged in as Test Sales Rep'),
    } as any;
    await assert.doesNotReject(() => returnToAdmin(restoreOkPage));
    assert.equal(loggedOut, true);

    // CriticalAbort redacts secrets and carries exit code 3
    const abort = new CriticalAbortError(
      'admin_restore_exhausted',
      'failed with sid=00D5e000001aBcD!AQEAQ9999999999999999999999999',
    );
    assert.equal(abort.exitCode, 3);
    assert.ok(!abort.message.includes('AQEAQ9999999999'));
  });
});

describe('Phase 2 PNB — Dynamic Test User Discovery, Access Matrix & Soft Caps (HC-7)', () => {
  it('[POS-01] discovers Test users without usernames, expands PS/PSG, queries 1 URA per user, and samples 1 per access path', async () => {
    const uraQueries: string[] = [];
    const fakeConn = {
      query: async (soql: string) => {
        if (soql.includes('FROM UserRecordAccess')) {
          uraQueries.push(soql);
          if (soql.includes('0055e0000000003AAA')) {
            throw new Error('ACCESS_ERR sid=00D5e000001aBcD!AQEAQ888888888888888888888888');
          }
          return {
            records: [{ RecordId: '0015e0000000001AAA', HasReadAccess: true, MaxAccessLevel: 'Edit' }],
          };
        }
        if (soql.includes('FROM User ')) {
          return {
            records: [
              { Id: '0055e0000000001AAA', Name: 'Test Alpha', Profile: { Name: 'Standard User' }, UserRole: { Name: 'Sales' }, IsActive: true },
              { Id: '0055e0000000002AAA', Name: 'Test Beta', Profile: { Name: 'Standard User' }, UserRole: { Name: 'Sales' }, IsActive: true },
              { Id: '0055e0000000003AAA', Name: 'Test Gamma', Profile: { Name: 'Read Only' }, UserRole: null, IsActive: true },
            ],
          };
        }
        if (soql.includes('FROM PermissionSetAssignment')) {
          return {
            records: [
              { AssigneeId: '0055e0000000001AAA', PermissionSet: { Name: 'Common_Base' }, PermissionSetGroup: null },
              { AssigneeId: '0055e0000000001AAA', PermissionSet: { Name: 'Sales_Edit' }, PermissionSetGroup: null },
              { AssigneeId: '0055e0000000002AAA', PermissionSet: { Name: 'Sales_Edit' }, PermissionSetGroup: null },
              { AssigneeId: '0055e0000000003AAA', PermissionSet: null, PermissionSetGroup: { DeveloperName: 'RO_Group' } },
            ],
          };
        }
        return { records: [] };
      },
    } as any;

    const discovered = await discoverTestUsers(fakeConn, { alias: 'qa', orgId15: '00D5e000001aBcD' });
    assert.equal(discovered.users.length, 3);
    assert.equal('username' in (discovered.users[0] as any), false);
    assert.deepEqual(discovered.users[2].permissionSetGroups, ['RO_Group']);

    const access = await queryUserRecordAccess(fakeConn, discovered.users, {
      'QA - Account': '0015e0000000001AAA',
    });
    assert.equal(uraQueries.length, 3); // Strictly ONE query per user
    assert.equal(access.anyCapable.length, 2);
    // Per-user error is recorded & redacted, never thrown
    assert.ok(access.users['0055e0000000003AAA'].error);
    assert.ok(!access.users['0055e0000000003AAA'].error!.includes('AQEAQ8888888888'));

    // Generic PS 'Common_Base' stripped -> Test Alpha and Test Beta share same access path!
    assert.equal(
      buildAccessPathKey(discovered.users[0], ['Common_Base']),
      buildAccessPathKey(discovered.users[1], ['Common_Base']),
    );

    const sampled = selectUsersByAccessPath(discovered.users, {
      access,
      requireLabels: ['QA - Account'],
      genericPermissionSets: ['Common_Base'],
      mode: 'sample',
    });
    assert.equal(sampled.eligibleCount, 2);
    assert.equal(sampled.selected.length, 1);
    assert.equal(sampled.selected[0].user.name, 'Test Alpha');

    const exhaustive = selectUsersByAccessPath(discovered.users, {
      access,
      requireLabels: ['QA - Account'],
      genericPermissionSets: ['Common_Base'],
      mode: 'exhaustive',
    });
    assert.equal(exhaustive.selected.length, 2);
  });

  it('[NEG-01] rejects bad Record IDs and enforces HC-7 soft caps (>10 and >20)', async () => {
    await assert.rejects(
      () => queryUserRecordAccess({ query: async () => ({ records: [] }) } as any, [], { Bad: 'not-an-id' }),
      /Invalid Salesforce Record ID/,
    );

    // Boundary 10: ok without flags
    assert.equal(enforceSoftCap(10), 'ok');

    // Boundary 11: requires exact confirmCount
    assert.throws(() => enforceSoftCap(11), SoftCapError);
    assert.throws(() => enforceSoftCap(11, { confirmCount: 10 }), SoftCapError);
    assert.equal(enforceSoftCap(11, { confirmCount: 11 }), 'over_10');

    // Boundary 21: requires exact confirmCount AND non-empty justification
    assert.throws(() => enforceSoftCap(21, { confirmCount: 21 }), SoftCapError);
    assert.throws(() => enforceSoftCap(21, { confirmCount: 21, justification: '   ' }), SoftCapError);
    assert.equal(enforceSoftCap(21, { confirmCount: 21, justification: 'Release sign-off matrix' }), 'over_20');
  });
});

describe('Phase 2 PNB — 4-State Results, Infra-Only Retry Merge, Expanded RCA & Read-Only Seed Guard', () => {
  it('[POS-01] merges ONLY infra-BLOCKED rows (including login-level expansion) and preserves FAIL', () => {
    const initial: MatrixRow[] = [
      buildMatrixRow({ tcId: 'TC-1', persona: 'Test A', recordIndex: 0, result: 'FAIL', failureCategory: 'VALIDATION', error: 'Expected error' }),
      buildMatrixRow({ tcId: 'TC-1', persona: 'Test B', recordIndex: 0, result: 'BLOCKED', failureCategory: 'SOFT_MARKER_FALSE_BLOCK', actual: 'Data Not Available' }),
      buildMatrixRow({ tcId: 'TC-1', persona: 'Test C', recordIndex: null, result: 'BLOCKED', failureCategory: 'IDENTITY_GATE', actual: 'Login banner lag' }),
      buildMatrixRow({ tcId: 'TC-1', persona: 'Test D', recordIndex: 0, result: 'NOT APPLICABLE', failureCategory: 'HARD_ACCESS_DENIAL' }),
    ];

    const retry: MatrixRow[] = [
      // Attempt to overwrite FAIL — MUST be ignored!
      buildMatrixRow({ tcId: 'TC-1', persona: 'Test A', recordIndex: 0, result: 'PASS' }),
      // Infra retry succeeds
      buildMatrixRow({ tcId: 'TC-1', persona: 'Test B', recordIndex: 0, result: 'PASS' }),
      // Login-level block expands to 2 record rows
      buildMatrixRow({ tcId: 'TC-1', persona: 'Test C', recordIndex: 0, result: 'PASS' }),
      buildMatrixRow({ tcId: 'TC-1', persona: 'Test C', recordIndex: 1, result: 'PASS' }),
    ];

    assert.equal(isRowInfraRetryEligible(initial[0]), false);
    assert.equal(isRowInfraRetryEligible(initial[1]), true);
    assert.equal(isInfraRetryable('DATABASE_MISMATCH'), false);
    assert.equal(isInfraRetryable('INFRASTRUCTURE_CACHE'), true);

    const merged = mergeRetryRows(initial, retry);
    assert.equal(merged.length, 5);
    assert.equal(merged[0].result, 'FAIL'); // Never hidden!
    assert.equal(merged[1].result, 'PASS');
    assert.equal(merged[1].firstPass?.failureCategory, 'SOFT_MARKER_FALSE_BLOCK');
    assert.equal(merged[2].result, 'PASS');
    assert.equal(merged[2].recordIndex, 0);
    assert.equal(merged[3].result, 'PASS');
    assert.equal(merged[3].recordIndex, 1);
    assert.equal(merged[4].result, 'NOT APPLICABLE');

    assert.deepEqual(recountTotals(merged), { PASS: 3, FAIL: 1, BLOCKED: 0, 'NOT APPLICABLE': 1, total: 5 });
    assert.equal(consolidateCaseResult(['PASS', 'NOT APPLICABLE']), 'PASS');
    assert.equal(consolidateCaseResult(['NOT APPLICABLE', 'NOT APPLICABLE']), 'NOT APPLICABLE');
    assert.equal(consolidateCaseResult(['PASS', 'BLOCKED']), 'BLOCKED');
    assert.equal(consolidateCaseResult(['BLOCKED', 'FAIL']), 'FAIL');
    assert.equal(consolidateCaseResult([]), 'BLOCKED');
    assert.equal(formatConciseCaption('TC-1', 'Test B', 'PASS', 'QA - Contact'), 'TC-1 / Test B / QA - Contact / PASS');
  });

  it('[POS-02] classifies new RCA categories and redacts retry-log.json', () => {
    assert.equal(classifyFailure('UNABLE_TO_LOCK_ROW').category, 'ISOLATION_DATA_CONFLICT');
    assert.equal(classifyFailure('Element is detached from DOM').category, 'INFRASTRUCTURE_CACHE');
    assert.equal(classifyFailure('verifyDatabase failed: expected Closed').category, 'DATABASE_MISMATCH');
    assert.equal(classifyFailure('HARD_ACCESS_DENIAL: Page not found').canonicalResult, 'NOT APPLICABLE');
    assert.equal(classifyFailure('Data Not Available').category, 'SOFT_MARKER_FALSE_BLOCK');

    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sf-qa-retry-'));
    const logPath = path.join(tmpDir, 'retry-log.json');
    writeRetryLog(
      [
        {
          timestamp: new Date().toISOString(),
          event: 'infra_block',
          tcId: 'TC-1',
          persona: 'Test B',
          failureCategory: 'SESSION',
          message: 'Expired at https://acme--qa.sandbox.my.salesforce.com/secur/frontdoor.jsp?sid=secret123',
        },
      ],
      logPath,
    );
    const entries = readRetryLog(logPath);
    assert.equal(entries.length, 1);
    assert.ok(!entries[0].message.includes('frontdoor.jsp'));
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it('[NEG-01] read-only mode refuses seeding when no approvedRecords entry exists', async () => {
    const prev = process.env.QA_READ_ONLY;
    process.env.QA_READ_ONLY = 'true';
    resetQaConfigCache();
    try {
      await assert.rejects(() => getOrSeedRecord('Account', 'Admin'), /BLOCKED \(read-only mode\)/);
    } finally {
      if (prev === undefined) delete process.env.QA_READ_ONLY;
      else process.env.QA_READ_ONLY = prev;
      resetQaConfigCache();
    }
  });
});
