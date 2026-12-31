import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { collectSpecReferences, validateReferences, type OrgValidationSnapshot } from '../../cli/validate';
import { computeSuiteStats, extractAverageDurationSeconds } from '../../cli/stats';

describe('validate analyzer on fixture spec files', () => {
  it('flags missing objects, unknown field labels, inactive record types, inactive picklists, missing tabs, and inactive flows', () => {
    const refs = collectSpecReferences([
      {
        filePath: 'tests/generated/Account-fields.spec.ts',
        content: `
          test('[BL-Account-FLS-admin-001] Visible fields @baseline @fls @positive', async ({ sfPage }) => {
            await sfPage.openRecord('Account', seededRecordId);
            await assertFieldsVisible(recordPage, ['Account Name', 'Deleted Field'], true);
            await recordPage.isFieldEditable('Assistant\\'s Name', { alreadyInEditMode: true });
          });
          test('[BL-Account-PICKLIST-admin-001] Picklist @baseline @picklist', async ({ sfPage }) => {
            await sfPage.openNewRecord('Account');
            await assertPicklistOptions(recordPage, 'Account Status', { contains: ['Active', 'RetiredValue'], excludes: [] });
          });
          test('[BL-Account-RT-admin-001] Record types @baseline @recordtype', async ({ sfPage }) => {
            await assertRecordTypeOptions(sfPage.page, { contains: ['Enterprise', 'OldRT'], excludes: [] });
          });
        `,
      },
      {
        filePath: 'tests/generated/tabs-visibility.spec.ts',
        content: `
          test('[BL-Org-TABS-admin-001] Tab check @baseline @tabs', async ({ sfPage }) => {
            await assertTabAvailable(nav, 'Accounts', true);
            await assertTabAvailable(nav, 'Ghost Tab', true);
          });
        `,
      },
      {
        filePath: 'tests/custom/my-flow.spec.ts',
        content: `
          test('Launch deleted flow', async ({ sfPage }) => {
            await sfPage.openRecord('Removed_Object__c', '001');
            await sfPage.launchFlow('Inactive_Flow');
          });
        `,
      },
    ]);

    const snapshot: OrgValidationSnapshot = {
      objects: {
        Account: {
          fieldLabels: new Set(['Account Name', 'Account Status', "Assistant's Name"]),
          activeRecordTypeNames: new Set(['Enterprise']),
          activePicklistValuesByFieldLabel: {
            'Account Status': new Set(['Active']),
          },
        },
      },
      tabLabels: new Set(['Accounts']),
      activeFlowApiNames: new Set(['Active_Flow']),
    };

    const issues = validateReferences(refs, snapshot);
    const messages = issues.map((i) => `${i.testId}: ${i.message}`);

    assert.equal(issues.length, 6);
    assert.equal(messages.some((m) => m.includes('BL-Account-FLS-admin-001') && m.includes('Deleted Field')), true);
    assert.equal(messages.some((m) => m.includes('BL-Account-PICKLIST-admin-001') && m.includes('RetiredValue')), true);
    assert.equal(messages.some((m) => m.includes('BL-Account-RT-admin-001') && m.includes('OldRT')), true);
    assert.equal(messages.some((m) => m.includes('BL-Org-TABS-admin-001') && m.includes('Ghost Tab')), true);
    assert.equal(messages.some((m) => m.includes('Removed_Object__c')), true);
    assert.equal(messages.some((m) => m.includes('Inactive_Flow')), true);
  });
});

describe('stats analyzer on fixture spec files', () => {
  it('computes suite, object, persona, tag, action, unreferenced flow, soft, and runtime stats', () => {
    const playwrightJson = {
      suites: [
        {
          title: 'Account-fields.spec.ts',
          specs: [
            {
              title: 't1',
              tests: [{ results: [{ duration: 4000 }, { duration: 6000 }] }],
            },
          ],
        },
      ],
    };

    assert.equal(extractAverageDurationSeconds(playwrightJson), 5);

    const stats = computeSuiteStats({
      files: [
        {
          filePath: 'tests/generated/Account-fields.spec.ts',
          suiteType: 'baseline',
          content: `
            test.beforeEach(({ }, testInfo) => {
              test.skip(testInfo.project.name !== 'Admin', 'Scoped');
            });
            test('[BL-Account-FLS-admin-001] Visible "Account Name" @baseline @fls @positive @dynamic-forms-unverified @soft', async () => {
              await assertFieldsVisible(recordPage, ['Name'], true, { soft: true });
            });
          `,
        },
        {
          filePath: 'tests/custom/flow-story.spec.ts',
          suiteType: 'custom',
          content: `
            test('Story flow', async ({ sfPage }) => {
              await sfPage.launchFlow('Covered_Flow');
            });
          `,
        },
      ],
      domainObjects: ['Account', 'Contact'],
      activeScreenFlows: [
        { ApiName: 'Covered_Flow', Label: 'Covered Flow', ProcessType: 'Flow' },
        { ApiName: 'Uncovered_Flow', Label: 'Uncovered Flow', ProcessType: 'Flow' },
        { ApiName: 'Auto_Flow', Label: 'Auto Flow', ProcessType: 'AutoLaunchedFlow' },
      ],
      playwrightResultsJson: playwrightJson,
      workers: 2,
    });

    assert.deepEqual(stats.testsBySuiteType, { baseline: 1, custom: 1 });
    assert.equal(stats.byObject['Account'], 1);
    assert.equal(stats.byPersona['Admin'], 1);
    assert.equal(stats.byTag['@baseline'], 1);
    assert.equal(stats.byAction['assertFieldsVisible'], 1);
    assert.equal(stats.byAction['launchFlow'], 1);
    assert.deepEqual(stats.objectsWithoutBaseline, ['Contact']);
    assert.deepEqual(stats.unreferencedScreenFlows, [{ apiName: 'Uncovered_Flow', label: 'Uncovered Flow' }]);
    assert.equal(stats.softOrDynamicFormsTests, 1);
    assert.equal(stats.estimatedSecondsSingleWorker, 10);
    assert.equal(stats.estimatedSecondsMultiWorker, 5);
  });
});
