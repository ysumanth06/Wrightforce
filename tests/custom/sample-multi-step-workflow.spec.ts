import { test, expect } from '../../fixtures/sf-fixtures';
import { RecordPage } from '../../page-objects/RecordPage';
import { ListViewPage } from '../../page-objects/ListViewPage';

/**
 * SAMPLE: Multi-Step Business Workflow Test
 *
 * Copy this file to your sprint folder and customize:
 *   tests/custom/sprint-XX/JIRA-XXXX-your-story/workflow.spec.ts
 *
 * This template shows how to test an end-to-end business process
 * that spans multiple pages and record interactions.
 */

test.describe('Sample: Case Creation to Resolution Workflow', () => {
  test('Create case, escalate, and resolve', async ({ sfPage }) => {
    // Step 1: Create a parent Account
    const account = await sfPage.createTestRecord('Account', {
      Name: 'Workflow Test Account',
    });

    // Step 2: Create a Contact under the Account
    const contact = await sfPage.createTestRecord('Contact', {
      LastName: 'Workflow Contact',
      AccountId: account.id,
    });

    // Step 3: Navigate to Case creation
    await sfPage.openNewRecord('Case');
    const casePage = new RecordPage(sfPage.page);

    // Step 4: Fill in Case details
    await casePage.fillLookup('Account Name', account.name);
    await casePage.fillLookup('Contact Name', 'Workflow Contact');
    await casePage.selectPicklist('Status', 'New');
    await casePage.selectPicklist('Priority', 'High');
    await casePage.fillField('Subject', `${sfPage.prefix}-Workflow Test Case`);
    await casePage.fillField('Description', 'Testing the end-to-end case workflow.');

    await sfPage.screenshot('case_creation_filled');

    // Step 5: Save the Case
    await casePage.clickSave();
    const toast = await casePage.getToastMessage();
    expect(toast).toContain('created');

    await sfPage.screenshot('case_created');

    // Step 6: Edit the Case -- escalate it
    await casePage.clickEdit();
    await casePage.selectPicklist('Status', 'Escalated');
    await casePage.clickSave();

    await sfPage.screenshot('case_escalated');

    // Step 7: Navigate to the Account to verify the Case appears in Related Lists
    await sfPage.openRecord('Account', account.id);
    const accountPage = new RecordPage(sfPage.page);
    const relatedLists = await accountPage.getRelatedLists();
    expect(relatedLists.some((rl) => rl.toLowerCase().includes('case'))).toBe(true);

    await sfPage.screenshot('account_related_case');
  });

  test('Verify list view shows recent cases', async ({ sfPage }) => {
    await sfPage.openObjectHome('Case');
    const listPage = new ListViewPage(sfPage.page);

    await listPage.selectListView('Recently Viewed');
    const rowCount = await listPage.getRowCount();
    expect(rowCount).toBeGreaterThan(0);

    await sfPage.screenshot('case_list_view');
  });
});
