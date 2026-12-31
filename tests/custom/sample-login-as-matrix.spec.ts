import { test, expect } from '../../fixtures/sf-fixtures';
import {
  assertButtonVisible,
  assertPositivePageAnchor,
  assertRecordAccessible,
} from '../../utils/baseline-assertions';
import { verifyLoginAsIdentity } from '../../utils/login-as';
import { quoteSoqlString, validateApiName, validateSalesforceId } from '../../utils/soql';

/**
 * Generic Multi-Persona Serial Login As Verification Spec.
 * Follows HC-3: SOQL effective permissions derive expectations; rendered Lightning UI decides PASS/FAIL.
 * Requires `--auth-mode login-as --read-only` and `QA_APPROVED_RECORD_ID=<18-char-Id>`
 * (plus optional `QA_APPROVED_OBJECT`, defaults to `Account`).
 */
test.describe('Multi-Persona Access Matrix (Login As)', () => {
  test(
    '[MATRIX-01] Verify Login As identity gate, record visibility, effective Edit/Delete access, and DB state',
    { tag: ['@matrix', '@security'] },
    async ({ sfPage }) => {
    const objectName = validateApiName(process.env.QA_APPROVED_OBJECT?.trim() || 'Account');
    const recordId = process.env.QA_APPROVED_RECORD_ID?.trim() || '';
    // qa-allow-skip: requires QA_APPROVED_RECORD_ID env var for live read-only Login As matrix
    test.skip(!recordId, 'Set QA_APPROVED_RECORD_ID to run read-only Login As matrix.');

    // 1. Confirm HC-9 exact-name Login As banner when running in login-as mode
    if (process.env.QA_AUTH_MODE === 'login-as' && sfPage.persona.userId) {
      const identityOk = await verifyLoginAsIdentity(sfPage.page, sfPage.persona.name, 5, 500);
      expect(identityOk, `Login As banner must confirm exact user "${sfPage.persona.name}"`).toBe(true);
    }

    // 2. Derive expected Edit/Delete from effective ObjectPermissions (Profile + PS + PSG)
    let expectedEdit = true;
    let expectedDelete = false;
    if (sfPage.persona.userId) {
      const uid = validateSalesforceId(sfPage.persona.userId);
      const psa = await sfPage.conn.query<{ PermissionSetId: string }>(
        `SELECT PermissionSetId FROM PermissionSetAssignment WHERE AssigneeId = '${uid}'`,
      );
      const psIds = (psa.records || []).map((r) => `'${validateSalesforceId(r.PermissionSetId)}'`);
      if (psIds.length > 0) {
        const ops = await sfPage.conn.query<{ PermissionsEdit: boolean; PermissionsDelete: boolean }>(
          `SELECT PermissionsEdit, PermissionsDelete FROM ObjectPermissions WHERE SobjectType = ${quoteSoqlString(objectName)} AND ParentId IN (${psIds.join(',')})`,
        );
        expectedEdit = (ops.records || []).some((r) => r.PermissionsEdit);
        expectedDelete = (ops.records || []).some((r) => r.PermissionsDelete);
      }
    }

    // 3. Open approved test record and verify rendered UI + positive anchor
    await sfPage.openRecord(objectName, recordId);
    await assertRecordAccessible(sfPage.page, true);
    await assertPositivePageAnchor(sfPage.page, 'record');

    // 4. Verify positive + negative UI button assertions on rendered Lightning page
    await assertButtonVisible(sfPage.page, 'Edit', expectedEdit, 'record');
    await assertButtonVisible(sfPage.page, 'Delete', expectedDelete, 'actionsMenu');
    await assertButtonVisible(sfPage.page, 'QA NonExistent Action', false, 'record');

    // 5. Verify persisted backend record via sfPage.verifyDatabase (jsforce)
    const dbCheck = await sfPage.verifyDatabase(
      `SELECT Id, Name FROM ${objectName} WHERE Id = '${validateSalesforceId(recordId)}' LIMIT 1`,
      { Id: recordId, Name: '!= null' },
    );
    expect(dbCheck.passed, dbCheck.errors.join('; ')).toBe(true);

    await sfPage.screenshot(`matrix_${sfPage.persona.name.replace(/[^a-zA-Z0-9]/g, '_')}`);
  });
});
