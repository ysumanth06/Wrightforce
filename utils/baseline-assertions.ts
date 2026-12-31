import { expect, type Page } from '@playwright/test';
import type { RecordPage } from '../page-objects/RecordPage';
import type { AppNavigation } from '../page-objects/AppNavigation';
import { getFieldByLabel, getMenuItemByName, SLDS } from './selectors';
import { recordMissingRenderFields } from './dynamic-forms-detector';
import { runBoxedStep } from './step-helper';

export const HARD_ACCESS_MARKERS: readonly string[] = [
  'Insufficient Privileges',
  'You do not have the level of access',
  "You don't have access",
  "couldn't find the record",
  'Record not found',
  'Page not found',
  "doesn't exist",
];

export const SOFT_ACCESS_MARKERS: readonly string[] = [
  'Data Not Available',
];

export interface AccessMarkerMatch {
  kind: 'hard' | 'soft' | 'none';
  marker?: string;
}

/**
 * Distinguish hard access denial (NOT APPLICABLE) from soft transient markers (retryable, never N/A).
 */
export function detectAccessMarker(pageText: string): AccessMarkerMatch {
  const lower = (pageText || '').toLowerCase();
  for (const marker of HARD_ACCESS_MARKERS) {
    if (lower.includes(marker.toLowerCase())) {
      return { kind: 'hard', marker };
    }
  }
  for (const marker of SOFT_ACCESS_MARKERS) {
    if (lower.includes(marker.toLowerCase())) {
      return { kind: 'soft', marker };
    }
  }
  return { kind: 'none' };
}

/**
 * Positive-anchor invariant (HC-4): before asserting an element is hidden/absent, confirm the
 * Lightning page/container actually rendered so blank or unsettled shells never false-pass.
 */
export async function assertPositivePageAnchor(
  page: Page,
  scope: 'record' | 'listView' | 'any' = 'any',
  timeout = 10_000,
): Promise<void> {
  const selector =
    scope === 'listView'
      ? 'lst-list-view-manager-header, force-list-view-manager-header, .forceListViewManagerHeader'
      : scope === 'record'
        ? 'records-lwc-highlights-panel, records-record-layout-section, force-highlights2'
        : 'records-lwc-highlights-panel, records-record-layout-section, lst-list-view-manager-header, one-app-nav-bar';

  const anchor = page.locator(selector).first();
  const visible = await anchor.waitFor({ state: 'visible', timeout }).then(() => true).catch(() => false);
  if (!visible) {
    const bodyText = (await page.textContent('body').catch(() => '')) || '';
    const marker = detectAccessMarker(bodyText);
    if (marker.kind === 'hard') {
      throw new Error(`HARD_ACCESS_DENIAL: ${marker.marker}`);
    }
    if (marker.kind === 'soft') {
      throw new Error(`SOFT_MARKER_FALSE_BLOCK: ${marker.marker}`);
    }
    throw new Error(`RECORD_NOT_RENDERED: Positive page anchor (${scope}) did not render before negative assertion.`);
  }
}

export interface AssertionOptions {
  soft?: boolean;
  timeout?: number;
}

export type ButtonScope = 'listView' | 'record' | 'actionsMenu';

function assertion(opts?: AssertionOptions) {
  return opts?.soft ? expect.soft : expect;
}

/**
 * 1. assertRecordAccessible: After `openRecord`, wait deterministically for EITHER the record header
 * (`records-lwc-highlights-panel` or main record title heading) OR an access-denied / not-found state
 * ("Insufficient Privileges" / "You don't have access" / "Record not found"). Never uses a fixed sleep.
 */
export async function assertRecordAccessible(
  page: Page,
  expected: boolean,
  opts?: AssertionOptions,
): Promise<void> {
  return runBoxedStep(`Assert record ${expected ? 'accessible' : 'denied'}`, async () => {
    const timeout = opts?.timeout ?? 15_000;
    const headerLocator = page
      .locator('records-lwc-highlights-panel, records-record-layout-section, slot[name="primaryField"] lightning-formatted-text')
      .first();
    const deniedLocator = page
      .getByText(/insufficient privileges|you don['’]t have access|record not found|looks like there['’]s a problem|doesn['’]t exist/i)
      .first();

    const state = await Promise.race<'accessible' | 'denied' | 'timeout'>([
      headerLocator.waitFor({ state: 'visible', timeout }).then(() => 'accessible' as const).catch(() => 'timeout' as const),
      deniedLocator.waitFor({ state: 'visible', timeout }).then(() => 'denied' as const).catch(() => 'timeout' as const),
    ]);

    let actualAccessible = state === 'accessible';
    if (state === 'timeout') {
      const headerVisible = await headerLocator.isVisible().catch(() => false);
      const deniedVisible = await deniedLocator.isVisible().catch(() => false);
      actualAccessible = headerVisible && !deniedVisible;
    }

    assertion(opts)(
      actualAccessible,
      `Expected record accessibility to be ${expected} (observed state: ${state})`,
    ).toBe(expected);
  });
}

async function waitVisible(locator: import('@playwright/test').Locator, timeout: number): Promise<boolean> {
  try {
    await locator.waitFor({ state: 'visible', timeout });
    return true;
  } catch {
    return false;
  }
}

async function checkOverflowMenuItem(page: Page, target: string, timeout: number): Promise<boolean> {
  const highlights = page.locator('records-lwc-highlights-panel').first();
  const moreBtn = highlights
    .getByRole('button', { name: /show more actions/i })
    .or(page.locator('records-lwc-highlights-panel lightning-button-menu button').first())
    .or(page.locator('lightning-button-menu[slot="actions"] button').first())
    .or(page.getByRole('button', { name: /show more actions/i }).first())
    .first();

  if (!(await waitVisible(moreBtn, timeout))) {
    return false;
  }

  await moreBtn.click();
  await waitVisible(page.getByRole('menuitem').first(), 5_000);
  const exactItem = page.getByRole('menuitem', { name: target, exact: true }).first();
  const fallbackItem = getMenuItemByName(page, target).first();
  const visible =
    (await exactItem.isVisible().catch(() => false)) ||
    (await fallbackItem.isVisible().catch(() => false));
  await page.keyboard.press('Escape').catch(() => {});
  return visible;
}

/**
 * 2. assertButtonVisible: Check a button in `listView`, `record`, or `actionsMenu`.
 * Waits deterministically for Lightning ribbon hydration, checks `"Show more actions"` overflow
 * menu when Salesforce collapses actions (such as Edit or Delete), and presses Escape.
 * Never clicks the target button or menu item.
 */
export async function assertButtonVisible(
  page: Page,
  target: string,
  expected: boolean,
  scope: ButtonScope,
  opts?: AssertionOptions,
): Promise<void> {
  return runBoxedStep(`Assert button "${target}" ${expected ? 'visible' : 'absent'} (${scope})`, async () => {
    const timeout = opts?.timeout ?? 10_000;

    if (scope === 'actionsMenu') {
      await waitVisible(page.locator('records-lwc-highlights-panel').first(), timeout);
      await waitVisible(page.locator('runtime_platform_actions-actions-ribbon').first(), 5_000);
      const directBtn = page
        .locator('records-lwc-highlights-panel')
        .getByRole('button', { name: target, exact: true })
        .first();
      const visible =
        (await directBtn.isVisible().catch(() => false)) ||
        (await checkOverflowMenuItem(page, target, 5_000));

      assertion(opts)(
        visible,
        `Actions menu item "${target}" should be ${expected ? 'visible' : 'absent'}`,
      ).toBe(expected);
      return;
    }

    const container =
      scope === 'listView'
        ? page.locator('lst-list-view-manager-header, force-list-view-manager-header, .forceListViewManagerHeader').first()
        : page.locator('records-lwc-highlights-panel, force-highlights2, .slds-page-header').first();

    if (!expected) {
      await assertPositivePageAnchor(page, scope === 'listView' ? 'listView' : 'record', timeout);
    }
    await waitVisible(container, timeout);
    if (scope === 'record') {
      await waitVisible(page.locator('runtime_platform_actions-actions-ribbon').first(), 5_000);
    }

    const scopedBtn = container.getByRole('button', { name: target, exact: true }).first();
    const scopedLink = container.getByRole('link', { name: target, exact: true }).first();
    const fallbackBtn = page.getByRole('button', { name: target, exact: true }).first();
    const fallbackLink = page.getByRole('link', { name: target, exact: true }).first();

    let visible =
      (await waitVisible(scopedBtn, expected ? 3_000 : 1_000)) ||
      (await scopedLink.isVisible().catch(() => false)) ||
      (await fallbackBtn.isVisible().catch(() => false)) ||
      (await fallbackLink.isVisible().catch(() => false));

    // Lightning frequently overflows Edit and quick actions into "Show more actions"
    if (!visible && scope === 'record') {
      visible = await checkOverflowMenuItem(page, target, 5_000);
    }

    assertion(opts)(
      visible,
      `Button "${target}" in ${scope} should be ${expected ? 'visible' : 'absent'}`,
    ).toBe(expected);
  });
}

/**
 * 3. assertFieldsVisible: Checks many fields in one test with soft assertions so every mismatch
 * is reported together instead of generating one Playwright test per field.
 * Records missing fields during positive checks so pilot runs auto-detect Dynamic Forms objects.
 */
export async function assertFieldsVisible(
  recordPage: RecordPage,
  targets: readonly string[],
  visible: boolean,
  opts?: AssertionOptions & { objectName?: string; page?: Page },
): Promise<void> {
  return runBoxedStep(`Assert ${targets.length} field(s) ${visible ? 'visible' : 'hidden'}`, async () => {
    await recordPage.ensureDetailsTab();
    if (!visible && opts?.page) {
      await assertPositivePageAnchor(opts.page, 'record', opts.timeout ?? 10_000);
    }
    const missingOnRender: string[] = [];
    for (const label of targets) {
      const isVis = await recordPage.isFieldVisible(label);
      if (visible && !isVis) {
        missingOnRender.push(label);
      }
      expect
        .soft(isVis, `Field "${label}" should be ${visible ? 'visible' : 'hidden'}`)
        .toBe(visible);
    }
    if (visible && opts?.objectName && missingOnRender.length > 0) {
      recordMissingRenderFields(opts.objectName, missingOnRender);
    }
  });
}

/**
 * 4. assertPicklistOptions: Must be called in edit or new mode.
 * Reads options via `RecordPage.getPicklistOptions` without selecting or saving.
 */
export async function assertPicklistOptions(
  recordPage: RecordPage,
  target: string,
  check: { contains?: readonly string[]; excludes?: readonly string[]; exact?: boolean },
  opts?: AssertionOptions,
): Promise<void> {
  return runBoxedStep(`Assert picklist options for "${target}"`, async () => {
    const rawOptions = await recordPage.getPicklistOptions(target);
    const options = rawOptions.filter((o) => o !== '--None--');
    const assertFn = assertion(opts);

    if (check.exact && check.contains) {
      assertFn(
        [...options].sort(),
        `Picklist "${target}" exact options mismatch`,
      ).toEqual([...check.contains].sort());
      return;
    }

    for (const expectedVal of check.contains || []) {
      assertFn(options, `Picklist "${target}" should contain "${expectedVal}"`).toContain(expectedVal);
    }
    for (const excludedVal of check.excludes || []) {
      assertFn(options, `Picklist "${target}" should exclude "${excludedVal}"`).not.toContain(excludedVal);
    }
  });
}

/**
 * 5. assertDependentPicklist: Selects the controlling value in the open form, then checks
 * dependent picklist options. Caller cancels the form with `recordPage.clickCancel()`.
 */
export async function assertDependentPicklist(
  recordPage: RecordPage,
  check: {
    controller: string;
    controllerValue: string;
    target: string;
    contains?: readonly string[];
    excludes?: readonly string[];
  },
  opts?: AssertionOptions,
): Promise<void> {
  await recordPage.selectPicklist(check.controller, check.controllerValue);
  await assertPicklistOptions(
    recordPage,
    check.target,
    { contains: check.contains, excludes: check.excludes },
    opts,
  );
}

/**
 * 6. assertRecordTypeOptions: After clicking New on the list view, reads the record type
 * selection modal. If no modal appears and exactly one record type is expected (and none excluded),
 * that is treated as a pass (Salesforce auto-skips the modal when only one RT is available).
 */
export async function assertRecordTypeOptions(
  page: Page,
  check: { contains?: readonly string[]; excludes?: readonly string[] },
  opts?: AssertionOptions,
): Promise<void> {
  return runBoxedStep('Assert record type options', async () => {
    const contains = check.contains || [];
    const excludes = check.excludes || [];
    const assertFn = assertion(opts);

    const modal = page.locator('records-record-type-selector, .changeRecordTypeRow, .recordTypePicker').first();
    const hasModal = await modal.isVisible({ timeout: opts?.timeout ?? 5_000 }).catch(() => false);

    if (!hasModal) {
      if (contains.length === 1 && excludes.length === 0) {
        // Exactly one record type available: Salesforce skips the picker modal directly into the form.
        const formVisible = await page
          .locator('records-record-edit-form, lightning-record-edit-form, .slds-modal__container')
          .first()
          .isVisible({ timeout: 5_000 })
          .catch(() => false);
        assertFn(formVisible, 'Single record type form should open directly when picker modal is skipped').toBe(true);
        await page.getByRole('button', { name: 'Cancel', exact: true }).first().click().catch(() => {});
        return;
      }
      assertFn(
        hasModal,
        `Expected record type selection modal for [${contains.join(', ')}] (excluding [${excludes.join(', ')}])`,
      ).toBe(true);
      return;
    }

    const labelLocators = page.locator(
      'records-record-type-selector label, .changeRecordTypeRightColumn .changeRecordTypeOptionRightColumn span, .recordTypePicker label',
    );
    const count = await labelLocators.count();
    const rendered: string[] = [];
    for (let i = 0; i < count; i++) {
      const text = (await labelLocators.nth(i).textContent())?.trim();
      if (text) rendered.push(text);
    }

    for (const expectedRt of contains) {
      assertFn(rendered, `Record type modal should contain "${expectedRt}"`).toContain(expectedRt);
    }
    for (const excludedRt of excludes) {
      assertFn(rendered, `Record type modal should exclude "${excludedRt}"`).not.toContain(excludedRt);
    }

    await page.getByRole('button', { name: 'Cancel', exact: true }).first().click().catch(() => {});
  });
}

/**
 * 7. assertTabAvailable: Open App Launcher, search the label in "All Items", check for an exact
 * result, and close the launcher. Does not depend on the tab being pinned in the nav bar.
 */
export async function assertTabAvailable(
  nav: AppNavigation,
  tabLabel: string,
  expected: boolean,
  opts?: AssertionOptions,
): Promise<void> {
  return runBoxedStep(`Assert tab "${tabLabel}" ${expected ? 'available' : 'hidden'}`, async () => {
    const available = await nav.isTabAvailableInAppLauncher(tabLabel);
    assertion(opts)(
      available,
      `Tab "${tabLabel}" in App Launcher All Items should be ${expected ? 'available' : 'hidden'}`,
    ).toBe(expected);
  });
}

/**
 * 8. assertRelatedLists: Compare rendered related list labels against expected/excluded lists.
 */
export async function assertRelatedLists(
  recordPage: RecordPage,
  check: { contains?: readonly string[]; excludes?: readonly string[] },
  opts?: AssertionOptions,
): Promise<void> {
  return runBoxedStep('Assert related lists', async () => {
    const rawLists = await recordPage.getRelatedLists();
    // Strip trailing record counts like "Contacts (3)" -> "Contacts"
    const normalized = rawLists.map((name) => name.replace(/\s*\(\d+\+?\)\s*$/, '').trim());
    const assertFn = assertion(opts);

    for (const expectedList of check.contains || []) {
      assertFn(normalized, `Related lists should contain "${expectedList}"`).toContain(expectedList);
    }
    for (const excludedList of check.excludes || []) {
      assertFn(normalized, `Related lists should exclude "${excludedList}"`).not.toContain(excludedList);
    }
  });
}

/**
 * 9. assertHelpText: Hover or focus the field's help icon and assert the tooltip contains expected text.
 */
export async function assertHelpText(
  recordPage: RecordPage,
  target: string,
  contains: string,
  opts?: AssertionOptions,
): Promise<void> {
  const text = await recordPage.getFieldHelpText(target);
  assertion(opts)(text, `Help text for "${target}" should contain "${contains}"`).toContain(contains);
}

/**
 * 9b. assertHelpTexts: Batched soft-assertion check for all help-text fields on a single record page,
 * avoiding dozens of full Lightning page reloads per object.
 */
export async function assertHelpTexts(
  recordPage: RecordPage,
  entries: ReadonlyArray<{ target: string; contains: string }>,
  _opts?: AssertionOptions,
): Promise<void> {
  await recordPage.ensureDetailsTab();
  for (const entry of entries) {
    const text = await recordPage.getFieldHelpText(entry.target);
    expect
      .soft(text, `Help text for "${entry.target}" should contain "${entry.contains}"`)
      .toContain(entry.contains);
  }
}

/**
 * 10. assertDefaultValue: In new mode, verify a field's default value matches expectation.
 */
export async function assertDefaultValue(
  recordPage: RecordPage,
  target: string,
  expected: string | boolean,
  opts?: AssertionOptions,
): Promise<void> {
  const actual = await recordPage.getFieldDefaultValue(target, { alreadyInNewMode: true });
  const expectedStr = typeof expected === 'boolean' ? String(expected) : expected;
  assertion(opts)(actual, `Default value for "${target}"`).toBe(expectedStr);
}

/**
 * 10b. assertDefaultValues: Batched soft-assertion check for all default-value fields in ONE new-record form.
 */
export async function assertDefaultValues(
  recordPage: RecordPage,
  entries: ReadonlyArray<{ target: string; expected: string | boolean }>,
  _opts?: AssertionOptions,
): Promise<void> {
  for (const entry of entries) {
    const actual = await recordPage.getFieldDefaultValue(entry.target, { alreadyInNewMode: true });
    const expectedStr = typeof entry.expected === 'boolean' ? String(entry.expected) : entry.expected;
    expect.soft(actual, `Default value for "${entry.target}"`).toBe(expectedStr);
  }
}

/**
 * 11. assertHighlightsFields: Assert compact layout field labels render in the highlights panel.
 */
export async function assertHighlightsFields(
  recordPage: RecordPage,
  contains: readonly string[],
  opts?: AssertionOptions,
): Promise<void> {
  return runBoxedStep(`Assert highlights panel (${contains.length} field(s))`, async () => {
    const values = await recordPage.getHighlightsFieldValues();
    const renderedKeys = Object.keys(values).map((k) => k.toLowerCase());
    const assertFn = assertion(opts);

    for (const label of contains) {
      const visible =
        renderedKeys.includes(label.toLowerCase()) ||
        (await recordPage.isHighlightsFieldVisible(label));
      assertFn(visible, `Highlights panel should show compact layout field "${label}"`).toBe(true);
    }
  });
}

/**
 * 12. assertFieldMaxLength: In edit or new mode, type `length + 1` characters, assert the input
 * holds exactly `length` characters (truncated by maxlength) OR a length error is shown. Cancels afterwards.
 */
export async function assertFieldMaxLength(
  recordPage: RecordPage,
  page: Page,
  target: string,
  length: number,
  opts?: AssertionOptions,
): Promise<void> {
  const overValue = 'A'.repeat(length + 1);
  const input = getFieldByLabel(page, target).first();
  await input.click();
  await input.fill(overValue);
  await input.blur();

  const actualVal = await input.inputValue().catch(() => '');
  const fieldError = await page
    .locator(`${SLDS.formElementError}, .pageLevelErrors li`)
    .first()
    .textContent({ timeout: 2_000 })
    .catch(() => '');

  const enforcedByTruncation = actualVal.length === length;
  const enforcedByError = Boolean(fieldError && /length|characters|maximum|too long|exceed/i.test(fieldError));

  assertion(opts)(
    enforcedByTruncation || enforcedByError,
    `Field "${target}" max length (${length}) was not enforced: input held ${actualVal.length} chars and error="${fieldError || ''}"`,
  ).toBe(true);

  await recordPage.clickCancel();
}
