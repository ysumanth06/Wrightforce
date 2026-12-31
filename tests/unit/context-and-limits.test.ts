import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  decodePicklistValidFor,
  extractPlainLiteralDefault,
  filterUiCapablePersonas,
  mergeEffectiveTabVisibilities,
  prioritizeLayoutFields,
  type PersonaFieldDescribe,
} from '../../generators/baseline-context';
import { compareMetadata, getChangedObjects, type OrgMetadata } from '../../utils/metadata-scanner';
import type { Persona } from '../../utils/auth';

describe('Persona filtering', () => {
  it('removes API-only profiles, Integration user licences, and missing users with warnings', () => {
    const personas: Persona[] = [
      { name: 'Admin', username: 'a@x.com', alias: 'a', expected: { profile: 'SysAdmin', role: '', permissionSets: [] } },
      { name: 'ApiOnly', username: 'b@x.com', alias: 'b', expected: { profile: 'API', role: '', permissionSets: [] } },
      { name: 'Analytics', username: 'c@x.com', alias: 'c', expected: { profile: 'Analytics', role: '', permissionSets: [] } },
      { name: 'Ghost', username: 'ghost@x.com', alias: 'g', expected: { profile: 'Std', role: '', permissionSets: [] } },
    ];

    const warnings: string[] = [];
    const { uiCapable, skipped } = filterUiCapablePersonas(
      personas,
      {
        Admin: {
          userId: '005000000000001AAA',
          username: 'a@x.com',
          isActive: true,
          profileId: '00e000000000001AAA',
          profileName: 'System Administrator',
          permissionsApiUserOnly: false,
          userLicenseName: 'Salesforce',
          roleId: null,
          roleName: null,
          permissionSetNames: [],
        },
        ApiOnly: {
          userId: '005000000000002AAA',
          username: 'b@x.com',
          isActive: true,
          profileId: '00e000000000002AAA',
          profileName: 'API Only Profile',
          permissionsApiUserOnly: true,
          userLicenseName: 'Salesforce',
          roleId: null,
          roleName: null,
          permissionSetNames: [],
        },
        Analytics: {
          userId: '005000000000003AAA',
          username: 'c@x.com',
          isActive: true,
          profileId: '00e000000000003AAA',
          profileName: 'Analytics Cloud Integration User',
          permissionsApiUserOnly: false,
          userLicenseName: 'Analytics Cloud Integration User',
          roleId: null,
          roleName: null,
          permissionSetNames: [],
        },
        Ghost: null,
      },
      (m) => warnings.push(m),
    );

    assert.deepEqual(uiCapable.map((p) => p.name), ['Admin']);
    assert.deepEqual(skipped.map((s) => s.personaName), ['ApiOnly', 'Analytics', 'Ghost']);
    assert.equal(warnings.length, 3);
  });
});

describe('Limits and prioritisation', () => {
  it('prioritises required -> first section -> custom -> alphabetical and truncates excess', () => {
    const mk = (name: string, label: string, extra: Partial<PersonaFieldDescribe> = {}): PersonaFieldDescribe => ({
      name,
      label,
      type: 'string',
      updateable: true,
      createable: true,
      nillable: true,
      ...extra,
    });

    const fields: PersonaFieldDescribe[] = [
      mk('Zeta', 'Zeta'),
      mk('Alpha', 'Alpha'),
      mk('Custom_B__c', 'Custom B'),
      mk('FirstSec', 'First Section Field'),
      mk('ReqField', 'Required Field', { nillable: false, createable: true }),
      mk('Custom_A__c', 'Custom A'),
    ];

    const { selected, truncated } = prioritizeLayoutFields(fields, ['FirstSec'], 4);
    assert.deepEqual(
      selected.map((f) => f.name),
      ['ReqField', 'FirstSec', 'Custom_A__c', 'Custom_B__c'],
    );
    assert.deepEqual(
      truncated.map((f) => f.name),
      ['Alpha', 'Zeta'],
    );
  });
});

describe('Dependent picklist bitmap, tab visibility merge, and default extraction', () => {
  it('decodes Salesforce base64 validFor bitmaps MSB-first', () => {
    // 0b1010_0000 = 0xA0 -> bits 0 and 2 set
    const b64 = Buffer.from([0xa0]).toString('base64');
    assert.equal(decodePicklistValidFor(b64, 0), true);
    assert.equal(decodePicklistValidFor(b64, 1), false);
    assert.equal(decodePicklistValidFor(b64, 2), true);
    assert.equal(decodePicklistValidFor(b64, 7), false);
  });

  it('merges profile tabVisibilities and PermissionSetTabSetting with any-grant-wins', () => {
    const merged = mergeEffectiveTabVisibilities(
      [
        { Name: 'standard-Account', Visibility: 'DefaultOn' },
        { Name: 'standard-Contact', Visibility: 'Hidden' },
        { Name: 'Custom_Tab__c', Visibility: 'Hidden' },
      ],
      [
        { Name: 'standard-Contact', Visibility: 'Visible' },
        { Name: 'Custom_Tab__c', Visibility: 'None' },
      ],
    );
    assert.equal(merged['standard-Account'], 'Available');
    assert.equal(merged['standard-Contact'], 'Available');
    assert.equal(merged['Custom_Tab__c'], 'Hidden');
  });

  it('extracts literal defaults and skips dynamic formulas', () => {
    assert.equal(extractPlainLiteralDefault({ type: 'string', defaultValue: 'Open' }), 'Open');
    assert.equal(extractPlainLiteralDefault({ type: 'boolean', defaultValue: true }), true);
    assert.equal(extractPlainLiteralDefault({ type: 'string', defaultValueFormula: '"Literal"' }), 'Literal');
    assert.equal(extractPlainLiteralDefault({ type: 'date', defaultValueFormula: 'TODAY()' }), undefined);
  });
});

describe('Extended MetadataDiff', () => {
  it('detects tab, layout, record type availability, and object permission drift', () => {
    const base: OrgMetadata = {
      objects: ['Account', 'Contact'],
      profiles: ['Standard User'],
      fieldPermissions: [],
      objectPermissions: [],
      validationRules: [],
      picklists: [],
      recordTypes: [],
      tabVisibilities: [{ Name: 'standard-Account', Visibility: 'DefaultOn', Profile: 'Standard User' }],
      layoutAssignments: [{ Layout: { Name: 'Account-Old Layout' }, Profile: { Name: 'Standard User' } }],
      orgWideDefaults: [],
      roles: [],
      flows: [],
      effectivePermissionsByPersona: {
        Rep: {
          personaName: 'Rep',
          objectAccess: [
            {
              SobjectType: 'Account',
              PermissionsCreate: true,
              PermissionsRead: true,
              PermissionsEdit: false,
              PermissionsDelete: false,
              PermissionsViewAllRecords: false,
              PermissionsModifyAllRecords: false,
            },
          ],
          fieldAccess: [],
        },
      },
      recordTypeAvailabilityByPersona: [
        { personaName: 'Rep', objectApiName: 'Account', availableRecordTypes: ['SMB'] },
      ],
      scannedAt: '2026-12-29T00:00:00Z',
    };

    const next: OrgMetadata = {
      ...base,
      tabVisibilities: [{ Name: 'standard-Account', Visibility: 'Hidden', Profile: 'Standard User' }],
      layoutAssignments: [{ Layout: { Name: 'Account-New Layout' }, Profile: { Name: 'Standard User' } }],
      effectivePermissionsByPersona: {
        Rep: {
          personaName: 'Rep',
          objectAccess: [
            {
              SobjectType: 'Account',
              PermissionsCreate: true,
              PermissionsRead: true,
              PermissionsEdit: true,
              PermissionsDelete: false,
              PermissionsViewAllRecords: false,
              PermissionsModifyAllRecords: false,
            },
          ],
          fieldAccess: [],
        },
      },
      recordTypeAvailabilityByPersona: [
        { personaName: 'Rep', objectApiName: 'Account', availableRecordTypes: ['Enterprise', 'SMB'] },
      ],
      scannedAt: '2026-12-30T00:00:00Z',
    };

    const diff = compareMetadata(base, next);
    assert.equal(diff.changedTabVisibilities.length, 1);
    assert.equal(diff.changedLayoutAssignments.length, 2);
    assert.equal(diff.changedRecordTypeAvailability.length, 1);
    assert.equal(diff.changedObjectPermissions.length, 1);
    assert.deepEqual(getChangedObjects(diff, ['Account', 'Contact']), ['Account']);
  });
});
