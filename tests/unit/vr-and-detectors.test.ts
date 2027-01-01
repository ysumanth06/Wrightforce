import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { parseVrFormula } from '../../utils/vr-formula-parser';
import { formatDynamicFormsReport } from '../../utils/dynamic-forms-detector';
import { suggestSeedOverrides } from '../../cli/precheck';
import { crossCheckDescribeVsEffective } from '../../generators/baseline-context';
import { generateHelptextBaseline } from '../../generators/helptext-generator';
import { generateDefaultsBaseline } from '../../generators/default-value-generator';
import { generateVrBaseline } from '../../generators/vr-test-generator';
import { collectSpecReferences } from '../../cli/validate';
import { createFixtureBaselineContext } from './fixtures/baseline-fixture';

describe('VR formula parser & VR generator (P1-1)', () => {
  it('parses ISPICKVAL, ISBLANK, NOT(ISBLANK), NOT(REGEX), TEXT()=, and numeric comparisons', () => {
    const r1 = parseVrFormula(`AND(ISPICKVAL(StageName, 'Closed Won'), ISBLANK(Description))`);
    assert.equal(r1.confidence, 'high');
    assert.deepEqual(r1.inputs, [
      { fieldApiName: 'StageName', action: 'selectPicklist', value: 'Closed Won' },
      { fieldApiName: 'Description', action: 'clear', value: '' },
    ]);

    const r2 = parseVrFormula(`NOT(REGEX(Email__c, "^[a-z]+@example.com$"))`);
    assert.equal(r2.confidence, 'high');
    assert.deepEqual(r2.inputs, [
      { fieldApiName: 'Email__c', action: 'fill', value: 'not-an-email' },
    ]);

    const r3 = parseVrFormula(`AND(Amount < 0, TEXT(Status__c) = "Active", NOT(ISBLANK(Notes__c)))`);
    assert.equal(r3.confidence, 'high');
    assert.equal(r3.inputs.some((i) => i.fieldApiName === 'Amount' && i.value === '-1'), true);
    assert.equal(r3.inputs.some((i) => i.fieldApiName === 'Status__c' && i.action === 'selectPicklist' && i.value === 'Active'), true);
    assert.equal(r3.inputs.some((i) => i.fieldApiName === 'Notes__c' && i.action === 'fill'), true);

    const r4 = parseVrFormula(`AND(ISCHANGED(StageName), ISPICKVAL(StageName, 'Closed Lost'))`);
    assert.equal(r4.confidence, 'partial');
    assert.equal(r4.isEditOnly, true);

    const r5 = parseVrFormula(
      `AND($RecordType.Name = "Credit Card", ISPICKVAL(Citizenship__c, 'Non-Resident Alien'), ISBLANK(Email__c))`,
    );
    assert.equal(r5.recordTypeName, 'Credit Card');
    assert.equal(r5.inputs.some((i) => i.fieldApiName === 'Name'), false);
    assert.equal(r5.inputs.some((i) => i.fieldApiName === 'Citizenship__c'), true);
    assert.equal(r5.inputs.some((i) => i.fieldApiName === 'Email__c' && i.action === 'clear'), true);
  });

  it('emits violating inputs and required non-VR fillers when VR formula parses', () => {
    const ctx = createFixtureBaselineContext();
    ctx.validationRules = [
      {
        Id: '03d000000000001AAA',
        ValidationName: 'Invalid_Email_VR',
        EntityDefinitionId: 'Contact',
        EntityDefinition: { QualifiedApiName: 'Contact' },
        Active: true,
        ErrorMessage: 'Invalid email format',
        Metadata: { errorConditionFormula: `NOT(REGEX(Email, "^.+@.+\\\\..+$"))` },
      },
    ];

    const suite = generateVrBaseline('Contact', ctx);
    assert.ok(suite);
    assert.equal(suite.content.includes(`await recordPage.fillField('Email', 'not-an-email');`), true);
    assert.equal(suite.content.includes(`await recordPage.fillField('Last Name', 'QA-VR-Probe');`), true);
    assert.equal(suite.content.includes(`expect(errorMessage).toContain('Invalid email format');`), true);
  });

  it('emits edit-mode VR test using seeded record and clickEdit() for NOT(ISNEW()) formulas', () => {
    const ctx = createFixtureBaselineContext();
    ctx.validationRules = [
      {
        Id: '03d000000000002AAA',
        ValidationName: 'Require_Risk_Tier_On_Edit',
        EntityDefinitionId: 'Account',
        EntityDefinition: { QualifiedApiName: 'Account' },
        Active: true,
        ErrorMessage: 'Risk Tier is required when editing an existing Account.',
        Metadata: { errorConditionFormula: `AND(NOT(ISNEW()), ISBLANK(TEXT(Risk_Tier__c)))` },
      },
    ];

    const suite = generateVrBaseline('Account', ctx);
    assert.ok(suite);
    assert.equal(suite.content.includes(`getOrSeedRecord('Account', 'Admin')`), true);
    assert.equal(suite.content.includes(`await sfPage.openRecord('Account', recordId);`), true);
    assert.equal(suite.content.includes(`await recordPage.clickEdit();`), true);
    assert.equal(suite.content.includes(`expect(errorMessage).toContain('Risk Tier is required when editing an existing Account.');`), true);
    assert.equal(suite.content.includes(`openNewRecord('Account')`), false);
  });
});

describe('Batched helptext, defaults, and shared seeded registry (P0-1 & P0-2)', () => {
  it('emits ONE batched test per object for helptext and defaults using shared getOrSeedRecord', () => {
    const ctx = createFixtureBaselineContext();
    const accDesc = ctx.describeAsPersona['Admin']['Account'];
    accDesc.fields.push(
      {
        name: 'ExtraHelp__c',
        label: 'Extra Help',
        type: 'string',
        updateable: true,
        createable: true,
        nillable: true,
        inlineHelpText: 'Second help tooltip',
        defaultValue: 'DefaultTwo',
      },
    );
    ctx.layoutFields['Admin|Account|master'].fieldApiNames.push('ExtraHelp__c');

    const helpSuite = generateHelptextBaseline('Account', ctx);
    assert.ok(helpSuite);
    assert.equal(helpSuite.tests.length, 1);
    assert.equal(helpSuite.content.includes('assertHelpTexts(recordPage, ['), true);
    assert.equal(helpSuite.content.includes('getOrSeedRecord('), true);
    assert.equal(helpSuite.content.includes('cleanupTestRecords'), false);

    const defSuite = generateDefaultsBaseline('Account', ctx);
    assert.ok(defSuite);
    assert.equal(defSuite.tests.length, 1);
    assert.equal(defSuite.content.includes('assertDefaultValues(recordPage, ['), true);
    assert.equal(defSuite.content.includes(`target: 'Extra Help'`), true);

    // Validate analyzer extracts batched targets
    const refs = collectSpecReferences([
      { filePath: 'tests/generated/Account-helptext.spec.ts', content: helpSuite.content },
      { filePath: 'tests/generated/Account-default-values.spec.ts', content: defSuite.content },
    ]);
    assert.equal(refs.some((r) => r.kind === 'field' && r.value === 'Extra Help'), true);
  });
});

describe('Dynamic Forms detector, seedOverrides suggester, and calculated field filter (P1-2, P2-1, P2-2)', () => {
  it('formats Dynamic Forms report only for unconfigured objects', () => {
    const findings = {
      Account: { objectName: 'Account', missingFields: ['Field A', 'Field B'], detectedAt: '2026-01-01T00:00:00Z' },
      Case: { objectName: 'Case', missingFields: ['Priority'], detectedAt: '2026-01-01T00:00:00Z' },
    };

    const report = formatDynamicFormsReport(findings, ['Case']);
    assert.ok(report);
    assert.equal(report.includes('Account: 2 missing field(s)'), true);
    assert.equal(report.includes('Case:'), false);
    assert.equal(report.includes('"dynamicFormsObjects": ["Account","Case"]'), true);
    assert.equal(formatDynamicFormsReport(findings, ['Account', 'Case']), null);
  });

  it('suggests seedOverrides from explicit fields and trigger message text', () => {
    const describeFields = [
      { name: 'CapabilityName__c', label: 'Capability Name', type: 'string', createable: true },
      { name: 'Parameters__c', label: 'Parameters', type: 'textarea', createable: true },
      {
        name: 'ImplementationType__c',
        label: 'Implementation Type',
        type: 'picklist',
        createable: true,
        picklistValues: [{ active: true, value: 'Standard', label: 'Standard' }],
      },
    ];
    const suggested = suggestSeedOverrides(
      [
        { fields: ['ImplementationType__c'], message: 'ImplementationType__c required' },
        { fields: [], message: 'Capability Name is required and Parameters__c must be valid JSON' },
      ],
      describeFields,
    );

    assert.equal(suggested.ImplementationType__c, 'Standard');
    assert.equal(suggested.CapabilityName__c, 'QA-CapabilityName');
    assert.equal(suggested.Parameters__c, '{"type":"object","properties":{}}');
  });

  it('skips calculated fields in crossCheckDescribeVsEffective', () => {
    const msgs = crossCheckDescribeVsEffective(
      'Admin',
      'Opportunity',
      {
        name: 'Opportunity',
        label: 'Opportunity',
        createable: true,
        queryable: true,
        updateable: true,
        deletable: true,
        fields: [
          {
            name: 'ExpectedRevenue',
            label: 'Expected Revenue',
            type: 'currency',
            updateable: false,
            createable: false,
            nillable: true,
            calculated: true,
          },
        ],
        recordTypeInfos: [],
      },
      {
        personaName: 'Admin',
        objectAccess: [],
        fieldAccess: [
          {
            SobjectType: 'Opportunity',
            Field: 'Opportunity.ExpectedRevenue',
            PermissionsRead: true,
            PermissionsEdit: true,
          },
        ],
      },
    );

    assert.deepEqual(msgs, []);
  });
});
