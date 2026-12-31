import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { createFixtureBaselineContext } from './fixtures/baseline-fixture';
import { formatDryRunTable, generateBaselineTests } from '../../generators/test-generator';

describe('Baseline generators with fixture metadata', () => {
  it('generates all baseline types cleanly with zero fake assertions', () => {
    const ctx = createFixtureBaselineContext();
    const suites = generateBaselineTests(ctx);

    const typesGenerated = new Set(suites.map((s) => s.type));
    for (const expectedType of [
      'crud',
      'fls',
      'actions',
      'recordtype',
      'picklist',
      'tabs',
      'relatedlists',
      'compact',
      'helptext',
      'defaults',
      'edge',
      'sharing',
      'vr',
    ]) {
      assert.equal(typesGenerated.has(expectedType), true, `Expected generator output for ${expectedType}`);
    }

    for (const s of suites) {
      assert.equal(s.content.includes('expect(true).toBe(true)'), false, `Fake assertion in ${s.fileName}`);
      assert.equal(s.content.includes('toBeGreaterThanOrEqual(0)'), false, `Tautology assertion in ${s.fileName}`);
      assert.equal(s.content.includes("typeof err"), false, `Typeof assertion in ${s.fileName}`);
    }
  });

  it('gates packaged objects, fields, and tabs per persona licence', () => {
    const ctx = createFixtureBaselineContext();
    const suites = generateBaselineTests(ctx);

    // ns__CustomObj__c should generate CRUD for licensed Admin, but skip unlicensed Standard Rep
    const pkgCrud = suites.find((s) => s.objectName === 'ns__CustomObj__c' && s.type === 'crud');
    assert.ok(pkgCrud);
    assert.equal(pkgCrud.tests.some((t) => t.persona === 'Admin'), true);
    assert.equal(pkgCrud.tests.some((t) => t.persona === 'Standard Rep'), false);
    assert.equal(
      pkgCrud.skippedByLicense.some((e) => e.personaName === 'Standard Rep' && e.message === 'skipped: no package licence for ns'),
      true,
    );

    // Account FLS should exclude ns__PkgField__c for unlicensed Standard Rep
    const accFls = suites.find((s) => s.objectName === 'Account' && s.type === 'fls');
    assert.ok(accFls);
    assert.equal(
      accFls.skippedByLicense.some((e) => e.personaName === 'Standard Rep' && e.component === 'ns__PkgField__c'),
      true,
    );
    // Off_Layout_Field__c is readable in describe but NOT on any layout -> never emitted
    assert.equal(accFls.content.includes('Off Layout Field'), false);

    // Tabs: Standard Rep skips packaged ns__PkgTab
    const tabs = suites.find((s) => s.type === 'tabs');
    assert.ok(tabs);
    assert.equal(
      tabs.skippedByLicense.some((e) => e.personaName === 'Standard Rep' && e.component === 'ns__PkgTab'),
      true,
    );
  });

  it('generates dependent picklists, per-persona record types, and OWD vs UserRecordAccess sharing', () => {
    const ctx = createFixtureBaselineContext();
    const suites = generateBaselineTests(ctx);

    // Dependent picklist
    const accPicklist = suites.find((s) => s.objectName === 'Account' && s.type === 'picklist');
    assert.ok(accPicklist);
    assert.equal(accPicklist.content.includes('assertDependentPicklist'), true);
    assert.equal(accPicklist.content.includes("controller: 'Account Status'"), true);
    assert.equal(accPicklist.content.includes("contains: ['Gold']"), true);
    assert.equal(accPicklist.content.includes("excludes: ['Archived']"), true);

    // Record types per persona (Standard Rep has SMB, excludes Enterprise; Master never included)
    const accRt = suites.find((s) => s.objectName === 'Account' && s.type === 'recordtype');
    assert.ok(accRt);
    assert.equal(accRt.content.includes('Master'), false);
    assert.equal(accRt.content.includes("contains: ['SMB'], excludes: ['Enterprise']"), true);

    // Private OWD sharing on Account stores IDs as constants, not in test titles
    const accSharing = suites.find((s) => s.objectName === 'Account' && s.type === 'sharing');
    assert.ok(accSharing);
    assert.equal(accSharing.content.includes('SHARING_RECORD_IDS.SAMPLE_ACCOUNT_1'), true);
    assert.equal(accSharing.tests.every((t) => !t.title.includes('001000000000001AAA')), true);

    // Public Read OWD sharing on Contact generates positive read tests per internal persona
    const contactSharing = suites.find((s) => s.objectName === 'Contact' && s.type === 'sharing');
    assert.ok(contactSharing);
    assert.equal(contactSharing.content.includes('OWD Read'), true);
  });

  it('produces deterministic stable test IDs and identical output on rerun', () => {
    const ctx1 = createFixtureBaselineContext();
    const ctx2 = createFixtureBaselineContext();

    const run1 = generateBaselineTests(ctx1);
    const run2 = generateBaselineTests(ctx2);

    assert.equal(run1.length, run2.length);
    for (let i = 0; i < run1.length; i++) {
      assert.deepEqual(
        run1[i].tests.map((t) => t.id),
        run2[i].tests.map((t) => t.id),
      );
      assert.equal(run1[i].content, run2[i].content);
    }
  });

  it('formats a dry-run count table cleanly', () => {
    const ctx = createFixtureBaselineContext({ objects: ['Account', 'Contact'] });
    const suites = generateBaselineTests(ctx);
    const table = formatDryRunTable(suites);
    assert.equal(table.includes('| Object | Type |'), true);
    assert.equal(table.includes('| Account | fls |'), true);
    assert.equal(table.includes('| Contact | edge |'), true);
    assert.equal(table.includes('| **Total** |'), true);
  });
});
