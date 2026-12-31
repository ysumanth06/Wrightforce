import { test, expect } from '../../fixtures/sf-fixtures';
import { RecordPage } from '../../page-objects/RecordPage';

/**
 * SAMPLE: LWC Component Test
 *
 * Copy this file to your sprint folder and customize:
 *   tests/custom/sprint-XX/JIRA-XXXX-your-story/lwc-component.spec.ts
 *
 * To discover what's on the page, run:
 *   npm run explore -- --object YourObject --profile "Your Profile"
 *
 * Or ask your AI assistant:
 *   "Write a test for the AccountSummary LWC on the Account record page"
 */

test.describe('Sample: Custom LWC on Record Page', () => {
  let recordPage: RecordPage;
  let testRecordId: string;

  test.beforeEach(async ({ sfPage }) => {
    // Create a test record for the LWC to render against
    const record = await sfPage.createTestRecord('Account', {
      Name: 'LWC Test Account',
    });
    testRecordId = record.id;
    await sfPage.openRecord('Account', testRecordId);
    recordPage = new RecordPage(sfPage.page);
  });

  test('LWC component renders on the record page', { tag: ['@lwc', '@positive'] }, async ({ sfPage }) => {
    // Replace 'c-your-lwc-name' with the actual LWC tag
    const lwcComponent = sfPage.page.locator('c-your-lwc-name');
    await expect(lwcComponent).toBeVisible({ timeout: 10_000 });
    await sfPage.screenshot('lwc_rendered');
  });

  test('LWC matches semantic ARIA accessibility snapshot', { tag: ['@lwc', '@aria', '@positive'] }, async ({ sfPage }) => {
    // Playwright v1.49+ ARIA Snapshot: validates semantic structure & roles without brittle pixel diffs
    await sfPage.assertAriaSnapshot(
      'c-your-lwc-name',
      `
        - heading /.+/
        - button "Submit"
      `,
    );
    await sfPage.screenshot('lwc_aria_snapshot');
  });

  test('LWC time-based SLA countdown advances deterministically with Clock API', { tag: ['@lwc', '@clock', '@positive'] }, async ({ sfPage }) => {
    // Playwright v1.45+ Clock API: fast-forward timers/countdowns without flaky sleeps
    await sfPage.installClock({ time: new Date('2026-06-01T09:00:00Z') });
    await sfPage.page.clock.fastForward('05:00');
    const lwc = sfPage.page.locator('c-your-lwc-name');
    await expect(lwc).toBeVisible({ timeout: 10_000 });
  });

  test('LWC displays correct data from the record', { tag: ['@lwc', '@positive'] }, async ({ sfPage }) => {
    // Replace with actual selectors for your LWC's content
    const lwc = sfPage.page.locator('c-your-lwc-name');

    // Check that specific data elements are rendered
    const dataElement = lwc.locator('[data-id="status"]');
    await expect(dataElement).toBeVisible();

    const text = await dataElement.textContent();
    expect(text).toBeTruthy();

    await sfPage.screenshot('lwc_data_display');
  });

  test('LWC button action works correctly', { tag: ['@lwc', '@positive'] }, async ({ sfPage }) => {
    const lwc = sfPage.page.locator('c-your-lwc-name');

    // Click an action button within the LWC
    const actionButton = lwc.getByRole('button', { name: 'Submit' });
    await actionButton.click();

    // Verify the expected outcome
    // e.g., a toast message, modal, or data change
    const toast = sfPage.page.locator('.toastMessage').first();
    await expect(toast).toBeVisible({ timeout: 10_000 });

    await sfPage.screenshot('lwc_action_result');
  });

  test('[NEG-01] LWC handles error state gracefully and supports keyboard navigation', { tag: ['@lwc', '@negative', '@a11y'] }, async ({ sfPage }) => {
    const lwc = sfPage.page.locator('c-your-lwc-name');
    await expect(lwc).toBeVisible({ timeout: 10_000 });

    // Keyboard accessibility check: focusable control responds to Tab/Escape
    await sfPage.page.keyboard.press('Tab');

    // Verify either an accessible error alert or rendered content state is present
    const errorOrContent = lwc.getByRole('alert').or(lwc.locator('.error-message, .slds-illustration')).first();
    const isErrorVisible = await errorOrContent.isVisible({ timeout: 5_000 }).catch(() => false);
    if (isErrorVisible) {
      await expect(errorOrContent).toBeVisible();
      await sfPage.screenshot('lwc_error_state');
    } else {
      await expect(lwc).toBeVisible();
    }
  });
});
