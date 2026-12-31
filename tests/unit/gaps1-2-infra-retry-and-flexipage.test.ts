import { describe, it } from 'node:test';
import * as assert from 'node:assert/strict';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import {
  buildTargetedRetryArgs,
  extractInfraRetryTargets,
  mergePlaywrightJsonReports,
  persistMergedRetryArtifacts,
} from '../../utils/infra-retry-runner';
import { countExecutedTestsFromReport, type JsonReport } from '../../utils/playwright-result-summary';
import { readRetryLog } from '../../utils/retry-log';
import {
  fetchDynamicFormsForObjects,
  normalizeFlexiPageFieldItem,
  parseFlexiPageMetadata,
  type FlexiPageMetadataShape,
} from '../../utils/flexipage-parser';
import { generateFlsBaseline } from '../../generators/field-test-generator';
import { createFixtureBaselineContext } from './fixtures/baseline-fixture';
import { parseRunArgs } from '../../cli/run';

describe('Gap 1 PNB — Automatic Targeted Infra-Only Retry Orchestrator (HC-5 / HC-8)', () => {
  it('[POS-01] extracts ONLY infra-BLOCKED tests, builds targeted args, merges recovery, and preserves genuine FAIL', () => {
    const pass1: JsonReport = {
      suites: [
        {
          title: 'Account-crud.spec.ts',
          file: 'tests/generated/Account-crud.spec.ts',
          specs: [
            {
              title: '[BL-Account-001] Read allowed',
              tests: [{ projectName: 'Admin', results: [{ status: 'passed' }] }],
            },
            {
              title: '[BL-Account-002] Edit button visible',
              tests: [
                {
                  projectName: 'Admin',
                  results: [
                    {
                      status: 'failed',
                      error: { message: 'Timeout 15000ms exceeded waiting for element' },
                    },
                  ],
                },
              ],
            },
            {
              title: '[BL-Account-003] VR blocks invalid save',
              tests: [
                {
                  projectName: 'Admin',
                  results: [
                    {
                      status: 'failed',
                      error: { message: 'FIELD_CUSTOM_VALIDATION_EXCEPTION: Expected error text' },
                    },
                  ],
                },
              ],
            },
            {
              title: '[BL-Account-004] Restricted record',
              tests: [
                {
                  projectName: 'ReadOnly',
                  results: [
                    {
                      status: 'failed',
                      error: { message: 'HARD_ACCESS_DENIAL: Insufficient Privileges' },
                    },
                  ],
                },
              ],
            },
          ],
        } as any,
      ],
    };

    const plan = extractInfraRetryTargets(pass1);
    assert.equal(plan.hasCriticalAbort, false);
    assert.equal(plan.infraTargets.length, 1);
    assert.equal(plan.infraTargets[0].specTitle, '[BL-Account-002] Edit button visible');
    assert.equal(plan.infraTargets[0].category, 'TIMEOUT');
    assert.equal(plan.nonRetryableFailures.length, 2); // VR FAIL + Hard Access N/A never retried!

    const args = buildTargetedRetryArgs(plan.infraTargets);
    assert.ok(args.includes('tests/generated/Account-crud.spec.ts'));
    assert.ok(args.includes('--project'));
    assert.ok(args.includes('Admin'));
    assert.ok(args.includes('--grep'));

    // Pass 2 retries [BL-Account-002] (recovers!) and even maliciously includes a pass for [BL-Account-003]
    const pass2: JsonReport = {
      suites: [
        {
          title: 'Account-crud.spec.ts',
          specs: [
            {
              title: '[BL-Account-002] Edit button visible',
              tests: [{ projectName: 'Admin', results: [{ status: 'passed' }] }],
            },
            {
              title: '[BL-Account-003] VR blocks invalid save',
              tests: [{ projectName: 'Admin', results: [{ status: 'passed' }] }],
            },
          ],
        },
      ],
    };

    const merged = mergePlaywrightJsonReports(pass1, pass2, plan.infraTargets);
    assert.equal(merged.retriedCount, 1);
    assert.equal(merged.recoveredCount, 1);
    assert.equal(merged.stillBlockedCount, 0);

    // Final counts: [001] passed + [002] recovered passed = 2 passed; [003] FAIL & [004] N/A untouched = 2 failed!
    const counts = countExecutedTestsFromReport(merged.mergedReport);
    assert.equal(counts.passed, 2);
    assert.equal(counts.failed, 2);

    // Persist merged artifacts and confirm retry-log.json written cleanly
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sf-qa-gap1-'));
    const jsonOut = path.join(tmpDir, 'playwright-results.json');
    const logOut = path.join(tmpDir, 'retry-log.json');
    persistMergedRetryArtifacts(merged, jsonOut, logOut);
    const entries = readRetryLog(logOut);
    assert.ok(entries.some((e) => e.event === 'infra_retry_batch_start'));
    assert.ok(entries.some((e) => e.event === 'infra_block' && e.message.includes('Recovered')));
    assert.ok(entries.some((e) => e.event === 'infra_retry_complete'));
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it('[NEG-01] halts on CRITICAL_ABORT without retrying and respects --no-infra-retry CLI flag', () => {
    const abortReport: JsonReport = {
      suites: [
        {
          title: 'Matrix',
          specs: [
            {
              title: '[TC-1] Check',
              tests: [
                {
                  projectName: 'Admin',
                  results: [
                    {
                      status: 'failed',
                      error: { message: '[CRITICAL_ABORT:org_id_mismatch] sid=00D5e000001aBcD!AQEAQ999999999999999999999999' },
                    },
                  ],
                },
              ],
            },
          ],
        },
      ],
    };

    const plan = extractInfraRetryTargets(abortReport);
    assert.equal(plan.hasCriticalAbort, true);
    assert.equal(plan.infraTargets.length, 0);
    assert.ok(!plan.criticalAbortMessages[0].includes('AQEAQ9999999999'));

    assert.equal(parseRunArgs(['--no-infra-retry']).noInfraRetry, true);
    assert.equal(parseRunArgs([]).noInfraRetry, false);
  });

  it('[BLK-01] boundary: empty report and retry that still fails keeps stillBlockedCount accurate', () => {
    const emptyPlan = extractInfraRetryTargets({ suites: [] });
    assert.equal(emptyPlan.infraTargets.length, 0);
    assert.equal(emptyPlan.hasCriticalAbort, false);

    const pass1: JsonReport = {
      suites: [
        {
          title: 'Suite',
          specs: [
            {
              title: '[TC-BLK] Flaky',
              tests: [
                {
                  projectName: 'Admin',
                  results: [{ status: 'failed', error: { message: 'Element is detached from DOM' } }],
                },
              ],
            },
          ],
        },
      ],
    };
    const pass2: JsonReport = {
      suites: [
        {
          title: 'Suite',
          specs: [
            {
              title: '[TC-BLK] Flaky',
              tests: [
                {
                  projectName: 'Admin',
                  results: [{ status: 'failed', error: { message: 'Still detached from DOM' } }],
                },
              ],
            },
          ],
        },
      ],
    };
    const plan = extractInfraRetryTargets(pass1);
    const merged = mergePlaywrightJsonReports(pass1, pass2, plan.infraTargets);
    assert.equal(merged.retriedCount, 1);
    assert.equal(merged.recoveredCount, 0);
    assert.equal(merged.stillBlockedCount, 1);
  });
});

describe('Gap 2 PNB — Direct FlexiPage Dynamic Forms Metadata Parser & Generator Integration', () => {
  const sampleFlexiPage: FlexiPageMetadataShape = {
    type: 'RecordPage',
    sobjectType: 'Account',
    flexiPageRegions: [
      {
        name: 'main',
        itemInstances: [
          {
            componentInstance: {
              componentName: 'flexipage:fieldSection',
              componentInstanceProperties: [{ name: 'columns', value: 'Facet-MainCols' }],
            },
          },
          {
            componentInstance: {
              componentName: 'flexipage:fieldSection',
              componentInstanceProperties: [{ name: 'columns', value: 'Facet-CondSection' }],
              visibilityRule: {
                criteria: [{ leftValue: '{!Record.Type}', operator: 'EQUAL', rightValue: 'Enterprise' }],
              },
            },
          },
        ],
      },
      {
        name: 'Facet-MainCols',
        itemInstances: [
          {
            componentInstance: {
              componentName: 'flexipage:column',
              componentInstanceProperties: [{ name: 'body', value: 'Facet-Col1' }],
            },
          },
        ],
      },
      {
        name: 'Facet-Col1',
        itemInstances: [
          {
            fieldInstance: {
              fieldItem: 'Record.Name',
              fieldInstanceProperties: [{ name: 'uiBehavior', value: 'required' }],
            },
          },
          {
            fieldInstance: {
              fieldItem: 'Record.AccountNumber',
              fieldInstanceProperties: [{ name: 'uiBehavior', value: 'readonly' }],
            },
          },
          {
            fieldInstance: {
              fieldItem: 'Record.Status__c',
              visibilityRule: {
                criteria: [{ leftValue: '{!Record.Rating}', operator: 'EQUAL', rightValue: 'Hot' }],
              },
            },
          },
          // Multi-hop relationship field should be ignored cleanly
          {
            fieldInstance: {
              fieldItem: 'Record.Owner.Email',
            },
          },
        ],
      },
      {
        name: 'Facet-CondSection',
        itemInstances: [
          {
            fieldInstance: {
              fieldItem: 'Record.AnnualRevenue',
            },
          },
        ],
      },
    ],
  };

  it('[POS-01] parses unconditional vs conditional fields (field-level + section-level) and uiBehavior overrides', () => {
    assert.equal(normalizeFlexiPageFieldItem('Record.AccountNumber'), 'AccountNumber');
    assert.equal(normalizeFlexiPageFieldItem('Record.Owner.Name'), null);
    assert.equal(normalizeFlexiPageFieldItem(''), null);

    const parsed = parseFlexiPageMetadata('Account', 'Account_Dynamic_Page', sampleFlexiPage);
    assert.equal(parsed.isDynamicForms, true);
    assert.deepEqual(parsed.unconditionalFieldApiNames.sort(), ['AccountNumber', 'Name']);
    assert.deepEqual(parsed.conditionalFieldApiNames.sort(), ['AnnualRevenue', 'Status__c']);
    assert.deepEqual(parsed.uiRequiredFieldApiNames, ['Name']);
    assert.deepEqual(parsed.uiReadOnlyFieldApiNames, ['AccountNumber']);
    assert.ok(parsed.firstSectionFieldApiNames.includes('Name'));
    assert.ok(parsed.firstSectionFieldApiNames.includes('AccountNumber'));
  });

  it('[POS-02] field-test-generator uses parsed FlexiPage unconditional fields, uiReadOnly/uiRequired, and @dynamic-forms-parsed tag', () => {
    const ctx = createFixtureBaselineContext({
      dynamicFormsLayouts: {
        Account: parseFlexiPageMetadata('Account', 'Account_Dynamic_Page', sampleFlexiPage),
      },
      dynamicFormsObjects: ['Account'],
    });

    const suite = generateFlsBaseline('Account', ctx);
    assert.ok(suite);
    assert.ok(suite!.content.includes('@dynamic-forms-parsed'));
    assert.ok(!suite!.content.includes('@dynamic-forms-unverified'));
    // Conditional field "Account Status" is NOT falsely asserted in unconditional visible list
    assert.ok(!suite!.content.includes('Account Status'));
    // uiBehavior=readonly moves AccountNumber to read-only check (`toBe(false)`)
    assert.ok(
      suite!.content.includes(`Field "Account Number" should be read-only`),
      'Account Number should be checked as read-only via FlexiPage uiBehavior',
    );
  });

  it('[NEG-01] Classic RecordPage (force:recordDetail only) is NOT flagged as Dynamic Forms and Tooling errors degrade gracefully', async () => {
    const classicPage: FlexiPageMetadataShape = {
      type: 'RecordPage',
      sobjectType: 'Contact',
      flexiPageRegions: [
        {
          name: 'main',
          itemInstances: [{ componentInstance: { componentName: 'force:recordDetail' } }],
        },
      ],
    };
    const parsed = parseFlexiPageMetadata('Contact', 'Contact_Classic', classicPage);
    assert.equal(parsed.isDynamicForms, false);
    assert.equal(parsed.allFieldApiNames.length, 0);

    // Live Tooling API mock: picks Dynamic Forms page over classic page
    const fakeConn = {
      tooling: {
        query: async () => ({
          records: [
            { Id: '0M0000000000001', DeveloperName: 'Account_Classic', EntityDefinition: { QualifiedApiName: 'Account' } },
            { Id: '0M0000000000002', DeveloperName: 'Account_Dynamic', EntityDefinition: { QualifiedApiName: 'Account' } },
          ],
        }),
        sobject: () => ({
          retrieve: async (id: string) =>
            id === '0M0000000000002'
              ? { DeveloperName: 'Account_Dynamic', Metadata: sampleFlexiPage }
              : { DeveloperName: 'Account_Classic', Metadata: classicPage },
        }),
      },
    } as any;

    const map = await fetchDynamicFormsForObjects(fakeConn, ['Account']);
    assert.ok(map.Account);
    assert.equal(map.Account.flexiPageName, 'Account_Dynamic');

    // Tooling API error degrades gracefully to {} without throwing
    const errConn = {
      tooling: {
        query: async () => {
          throw new Error('INSUFFICIENT_ACCESS sid=00D5e000001aBcD!AQEAQ999999999999999999999999');
        },
      },
    } as any;
    const empty = await fetchDynamicFormsForObjects(errConn, ['Account']);
    assert.deepEqual(empty, {});
  });
});
