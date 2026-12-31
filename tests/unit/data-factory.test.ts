import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { buildPayloadFromDescribe, selectPicklistDefault, type DescribeSObjectLike } from '../../utils/data-factory';

describe('Smart data-factory payload builder', () => {
  it('fills required picklist (Opportunity.StageName) and future CloseDate', () => {
    const oppDescribe: DescribeSObjectLike = {
      name: 'Opportunity',
      fields: [
        { name: 'Name', type: 'string', label: 'Name', nillable: false, createable: true, length: 120 },
        {
          name: 'StageName',
          type: 'picklist',
          label: 'Stage',
          nillable: false,
          createable: true,
          picklistValues: [
            { value: 'Retired', active: false, defaultValue: true },
            { value: 'Prospecting', active: true, defaultValue: false },
            { value: 'Qualification', active: true, defaultValue: true },
          ],
        },
        { name: 'CloseDate', type: 'date', label: 'Close Date', nillable: false, createable: true },
      ],
    };

    const { payload, requiredReferenceFields } = buildPayloadFromDescribe(oppDescribe, 'Opportunity', {
      namePrefix: 'QA',
    });

    assert.equal(payload.StageName, 'Qualification');
    assert.equal(typeof payload.CloseDate, 'string');
    assert.equal(String(payload.CloseDate) > new Date().toISOString().slice(0, 10), true);
    assert.equal(String(payload.Name).startsWith('QA-'), true);
    assert.equal(requiredReferenceFields.length, 0);
  });

  it('collects required reference fields (Master-Detail/Lookup) and skips auto-number Name', () => {
    const childDescribe: DescribeSObjectLike = {
      name: 'AIAgentDefinition__c',
      fields: [
        { name: 'Name', type: 'string', label: 'Name', nillable: false, createable: false, autoNumber: true },
        {
          name: 'LLMConfiguration__c',
          type: 'reference',
          label: 'LLM Configuration',
          nillable: false,
          createable: true,
          referenceTo: ['LLMConfiguration__c'],
        },
        { name: 'OwnerId', type: 'reference', label: 'Owner', nillable: false, createable: true, defaultedOnCreate: true, referenceTo: ['User'] },
        { name: 'ShortCode__c', type: 'string', label: 'Short Code', nillable: false, createable: true, length: 8 },
      ],
    };

    const { payload, requiredReferenceFields } = buildPayloadFromDescribe(childDescribe, 'AIAgentDefinition__c', {
      namePrefix: 'QA',
    });

    assert.equal(payload.Name, undefined);
    assert.equal(String(payload.ShortCode__c).length <= 8, true);
    assert.deepEqual(requiredReferenceFields.map((f) => f.name), ['LLMConfiguration__c']);
  });

  it('uses LastName on Contact (never read-only compound Name) and Subject on Case', () => {
    const contactDesc: DescribeSObjectLike = {
      name: 'Contact',
      fields: [
        { name: 'Name', type: 'string', label: 'Full Name', nillable: false, createable: false },
        { name: 'LastName', type: 'string', label: 'Last Name', nillable: false, createable: true, length: 80 },
      ],
    };
    const cRes = buildPayloadFromDescribe(contactDesc, 'Contact', { namePrefix: 'QA' });
    assert.equal(cRes.payload.Name, undefined);
    assert.equal(String(cRes.payload.LastName).startsWith('QA-'), true);

    const caseDesc: DescribeSObjectLike = {
      name: 'Case',
      fields: [
        { name: 'CaseNumber', type: 'string', label: 'Case Number', nillable: false, createable: false, autoNumber: true },
        { name: 'Subject', type: 'string', label: 'Subject', nillable: true, createable: true, length: 255 },
      ],
    };
    const caseRes = buildPayloadFromDescribe(caseDesc, 'Case', { namePrefix: 'QA' });
    assert.equal(String(caseRes.payload.Subject).startsWith('QA-'), true);
  });

  it('selectPicklistDefault falls back to first active value when no active default exists', () => {
    assert.equal(
      selectPicklistDefault({
        name: 'Status',
        type: 'picklist',
        nillable: false,
        createable: true,
        picklistValues: [
          { value: 'Inactive', active: false, defaultValue: true },
          { value: 'New', active: true, defaultValue: false },
        ],
      }),
      'New',
    );
  });
});
