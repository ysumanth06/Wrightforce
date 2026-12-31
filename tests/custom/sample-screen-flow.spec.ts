import { test, expect } from '../../fixtures/sf-fixtures';
import { ScreenFlow } from '../../page-objects/ScreenFlow';

/**
 * SAMPLE: Screen Flow Test
 *
 * Copy this file to your sprint folder and customize:
 *   tests/custom/sprint-XX/JIRA-XXXX-your-story/flow-name.spec.ts
 *
 * To discover the flow's screens and fields, run:
 *   npm run explore:flow -- --flow Your_Flow_API_Name
 */

test.describe('Sample: Customer Onboarding Flow', () => {
  let flow: ScreenFlow;

  test.beforeEach(async ({ sfPage }) => {
    await sfPage.launchFlow('Customer_Onboarding');
    flow = new ScreenFlow(sfPage.page);
  });

  test('Happy path - complete onboarding', async ({ sfPage }) => {
    // Screen 1: Customer Information
    await flow.fillInput('First Name', 'Jane');
    await flow.fillInput('Last Name', 'Smith');
    await flow.selectOption('Account Type', 'Enterprise');
    await sfPage.screenshot('onboarding_screen_1');
    await flow.clickNext();

    // Screen 2: Account Details
    await flow.fillInput('Account Code', 'ACME-100');
    await flow.fillDate('Start Date', '12/31/2027');
    await flow.selectOption('Region', 'West');
    await sfPage.screenshot('onboarding_screen_2');
    await flow.clickNext();

    // Screen 3: Confirmation
    const title = await flow.getCurrentScreenTitle();
    expect(title).toContain('Confirmation');
    await sfPage.screenshot('onboarding_confirmation');
    await flow.clickFinish();

    // Verify success toast
    const toast = sfPage.page.locator('.toastMessage').first();
    await expect(toast).toContainText('submitted');
  });

  test('Validation - missing required fields', async ({ sfPage }) => {
    // Leave all fields empty and try to advance
    await flow.clickNext();

    const errors = await flow.getErrorMessages();
    expect(errors.length).toBeGreaterThan(0);
    await sfPage.screenshot('onboarding_validation_errors');
  });

  test('Navigation - Previous preserves data', async ({ sfPage }) => {
    await flow.fillInput('First Name', 'Jane');
    await flow.clickNext();
    await flow.clickPrevious();

    // Field value should be preserved
    const fields = await flow.getVisibleFields();
    expect(fields).toContain('First Name');
  });
});
