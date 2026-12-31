import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { quoteSoqlString, soqlInList, validateApiName, validateSalesforceId } from '../../utils/soql';
import { namespaceFromApiName, personaHasPackageAccess } from '../../utils/package-license-gating';

describe('SOQL safety helpers', () => {
  it('escapes quotes, backslashes, and control characters', () => {
    assert.equal(quoteSoqlString("O'Brien\\test"), "'O\\'Brien\\\\test'");
    assert.equal(quoteSoqlString('line1\nline2'), "'line1\\nline2'");
  });

  it('validates 15- and 18-char Salesforce IDs and rejects injection', () => {
    assert.equal(validateSalesforceId('001000000000001'), '001000000000001');
    assert.equal(validateSalesforceId('001000000000001AAA'), '001000000000001AAA');
    assert.throws(() => validateSalesforceId("001' OR 1=1--"));
    assert.throws(() => validateSalesforceId('short'));
  });

  it('validates Salesforce API names and builds IN lists safely', () => {
    assert.equal(validateApiName('Account'), 'Account');
    assert.equal(validateApiName('My_Object__c'), 'My_Object__c');
    assert.equal(validateApiName('ns__Custom_Field__c'), 'ns__Custom_Field__c');
    assert.throws(() => validateApiName('Account; DROP TABLE'));
    assert.equal(soqlInList(['Account', 'Contact'], 'apiName'), "'Account', 'Contact'");
  });
});

describe('Namespace detection', () => {
  it('does NOT treat custom objects like My_Object__c as packaged', () => {
    assert.equal(namespaceFromApiName('My_Object__c', ['ns', 'copado']), null);
    assert.equal(namespaceFromApiName('Custom_Field__c', ['ns']), null);
    assert.equal(namespaceFromApiName('Account', ['ns']), null);
  });

  it('detects installed managed package namespaces accurately', () => {
    assert.equal(namespaceFromApiName('ns__Obj__c', ['ns']), 'ns');
    assert.equal(namespaceFromApiName('NS__Field__c', ['ns']), 'ns');
    assert.equal(namespaceFromApiName('other__Obj__c', ['ns']), null);
  });

  it('enforces per-persona package licence gating', () => {
    const licences = { Admin: ['ns'], Rep: [] };
    assert.equal(personaHasPackageAccess(licences, 'Admin', 'ns__Obj__c', ['ns']), true);
    assert.equal(personaHasPackageAccess(licences, 'Rep', 'ns__Obj__c', ['ns']), false);
    assert.equal(personaHasPackageAccess(licences, 'Rep', 'My_Object__c', ['ns']), true);
  });
});
