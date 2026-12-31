import type { Page, Locator } from '@playwright/test';
import { waitForPageReady, waitForSpinner, captureScreenshot } from '../utils/sf-helpers';
import {
  getFieldByLabel,
  getButtonByName,
  getRecordField,
  getRecordSection,
  getPicklistCombobox,
  getRelatedList,
  LIGHTNING,
  RECORD_PAGE,
  SLDS,
} from '../utils/selectors';

export class RecordPage {
  constructor(private page: Page) {}

  async fillField(label: string, value: string): Promise<void> {
    const field = getFieldByLabel(this.page, label);
    await field.click();
    await field.fill(value);
  }

  async selectPicklist(label: string, value: string): Promise<void> {
    const combobox = getPicklistCombobox(this.page, label).first();
    const trigger = combobox.locator('button[role="combobox"], button.slds-combobox__input').first();
    const hasTrigger = await trigger.waitFor({ state: 'visible', timeout: 15_000 }).then(() => true).catch(() => false);
    const clickTarget = hasTrigger ? trigger : combobox;

    await clickTarget.scrollIntoViewIfNeeded().catch(() => {});
    await clickTarget.click();

    const scopedOption = combobox
      .locator('lightning-base-combobox-item')
      .filter({ hasText: value })
      .first();
    const fallbackOption = this.page
      .locator('lightning-base-combobox-item, [role="listbox"] [role="option"]')
      .filter({ hasText: value })
      .first();

    let opened = await scopedOption
      .waitFor({ state: 'visible', timeout: 2_000 })
      .then(() => true)
      .catch(() => false);

    // Lightning modal comboboxes can swallow the first click during initial hydration; retry once
    if (!opened) {
      await clickTarget.click();
      opened = await scopedOption
        .waitFor({ state: 'visible', timeout: 4_000 })
        .then(() => true)
        .catch(() => false);
    }

    if (opened) {
      await scopedOption.click();
    } else {
      await fallbackOption.waitFor({ state: 'visible', timeout: 5_000 });
      await fallbackOption.click();
    }
    await waitForSpinner(this.page, 5_000);
  }

  async getPicklistOptions(label: string): Promise<string[]> {
    const combobox = getPicklistCombobox(this.page, label).first();
    const trigger = combobox.locator('button[role="combobox"], button.slds-combobox__input').first();
    const hasTrigger = await trigger.waitFor({ state: 'visible', timeout: 15_000 }).then(() => true).catch(() => false);
    if (hasTrigger) {
      await trigger.scrollIntoViewIfNeeded().catch(() => {});
      await trigger.click();
    } else {
      await combobox.click();
    }

    const scopedOptions = combobox.locator('lightning-base-combobox-item');
    await scopedOptions.first().waitFor({ state: 'visible', timeout: 5_000 }).catch(() => {});

    let count = await scopedOptions.count();
    let optionsLocator = scopedOptions;
    if (count === 0) {
      const listboxOptions = this.page.locator('[role="listbox"]:visible [role="option"]');
      count = await listboxOptions.count();
      optionsLocator = listboxOptions;
    }

    const texts: string[] = [];
    for (let i = 0; i < count; i++) {
      const text = await optionsLocator.nth(i).textContent();
      if (text?.trim()) texts.push(text.trim());
    }

    await this.page.keyboard.press('Escape');
    return texts;
  }

  async getFieldValue(label: string): Promise<string> {
    const field = getRecordField(this.page, label);
    const outputField = field.locator(
      `${LIGHTNING.outputField}, ${RECORD_PAGE.outputField}, ${LIGHTNING.formattedText}, ` +
      `${LIGHTNING.formattedUrl}, ${LIGHTNING.formattedEmail}, ${LIGHTNING.formattedPhone}`
    );

    try {
      return (await outputField.first().textContent({ timeout: 5_000 }))?.trim() || '';
    } catch {
      return '';
    }
  }

  async ensureDetailsTab(): Promise<void> {
    const detailsTab = this.page.getByRole('tab', { name: 'Details', exact: true }).first();
    if (await detailsTab.isVisible().catch(() => false)) {
      const selected = await detailsTab.getAttribute('aria-selected').catch(() => null);
      if (selected !== 'true') {
        await detailsTab.click();
        await waitForPageReady(this.page);
      }
    }
    await this.page.locator(RECORD_PAGE.layoutItem).first().waitFor({ state: 'visible', timeout: 10_000 }).catch(() => {});
  }

  async isFieldVisible(label: string): Promise<boolean> {
    try {
      const field = getRecordField(this.page, label).first();
      return await field.isVisible();
    } catch {
      return false;
    }
  }

  async isFieldEditable(label: string, opts?: { alreadyInEditMode?: boolean }): Promise<boolean> {
    try {
      if (!opts?.alreadyInEditMode) {
        await this.clickEdit();
        await waitForPageReady(this.page);
      }

      const input = getFieldByLabel(this.page, label).first();
      const isVisible = await input.isVisible({ timeout: 3_000 }).catch(() => false);
      if (!isVisible) return false;

      const isDisabled = await input.isDisabled().catch(() => false);
      const readOnly = await input.getAttribute('readonly').catch(() => null);
      return !isDisabled && readOnly === null;
    } catch {
      return false;
    }
  }

  async isFieldRequired(label: string): Promise<boolean> {
    try {
      const input = getFieldByLabel(this.page, label).first();
      if (await input.waitFor({ state: 'visible', timeout: 5_000 }).then(() => true).catch(() => false)) {
        const reqAttr = await input.getAttribute('required').catch(() => null);
        const ariaReq = await input.getAttribute('aria-required').catch(() => null);
        if (reqAttr !== null || ariaReq === 'true') return true;
      }
    } catch {
      // fall back to SLDS required asterisk lookup
    }

    const field = getRecordField(this.page, label).first();
    const required = field.locator(SLDS.requiredAbbr);
    try {
      return (await required.count()) > 0;
    } catch {
      return false;
    }
  }

  async clickSave(): Promise<void> {
    const saveBtn = this.page
      .locator('button[name="SaveEdit"]')
      .or(this.page.getByRole('button', { name: 'Save', exact: true }))
      .first();
    await saveBtn.click();
    await waitForSpinner(this.page);
    await waitForPageReady(this.page);
  }

  async clickEdit(): Promise<void> {
    try {
      const pencilBtn = this.page.locator('records-lwc-highlights-panel button[name="Edit"], button[name="Edit"]').first();
      await pencilBtn.waitFor({ state: 'visible', timeout: 3_000 });
      await pencilBtn.click();
      await waitForPageReady(this.page);
      return;
    } catch {
      // fall through
    }

    try {
      const directEdit = this.page.locator('records-lwc-highlights-panel').getByRole('button', { name: 'Edit', exact: true }).first();
      await directEdit.waitFor({ state: 'visible', timeout: 2_000 });
      await directEdit.click();
      await waitForPageReady(this.page);
      return;
    } catch {
      // Edit may be inside "Show more actions" overflow menu
    }

    const moreBtn = this.page
      .locator('records-lwc-highlights-panel')
      .getByRole('button', { name: /show more actions/i })
      .first();
    if (await moreBtn.isVisible().catch(() => false)) {
      await moreBtn.click();
      const editItem = this.page.getByRole('menuitem', { name: 'Edit', exact: true }).first();
      await editItem.waitFor({ state: 'visible', timeout: 5_000 });
      await editItem.click();
      await waitForPageReady(this.page);
      return;
    }

    await getButtonByName(this.page, 'Edit').first().click();
    await waitForPageReady(this.page);
  }

  async clickDelete(): Promise<void> {
    const actions = this.page.locator('lightning-button-menu[slot="actions"]').first();
    await actions.click();
    await this.page.getByRole('menuitem', { name: 'Delete' }).click();

    const confirmBtn = this.page.locator(SLDS.modal).getByRole('button', { name: 'Delete' });
    await confirmBtn.click();
    await waitForSpinner(this.page);
  }

  async clickCancel(): Promise<void> {
    const cancelBtn = this.page
      .locator('button[name="CancelEdit"]')
      .or(this.page.getByRole('button', { name: 'Cancel', exact: true }))
      .first();
    await cancelBtn.click();
    await waitForPageReady(this.page);
  }

  async getErrorMessage(): Promise<string> {
    try {
      const pageError = this.page.locator(
        `${SLDS.formElementError}, .pageLevelErrors li, ` +
        `force-record-layout-section .slds-text-color_error`
      ).first();
      await pageError.waitFor({ state: 'visible', timeout: 5_000 });
      return (await pageError.textContent())?.trim() || '';
    } catch {
      return '';
    }
  }

  async getAllErrorMessages(): Promise<string[]> {
    const errors: string[] = [];
    const selector =
      `${SLDS.formElementError}, .pageLevelErrors li, .errorsList li, ` +
      `records-record-edit-error .errorsList li, .slds-popover_error .errorsList li, ` +
      `records-record-edit-error .slds-popover__body, force-record-layout-section .slds-text-color_error`;
    const errorElements = this.page.locator(selector);
    await errorElements.first().waitFor({ state: 'visible', timeout: 5_000 }).catch(() => {});

    const count = await errorElements.count();
    for (let i = 0; i < count; i++) {
      const text = await errorElements.nth(i).textContent();
      if (text?.trim()) errors.push(text.trim());
    }
    return [...new Set(errors)];
  }

  async getToastMessage(): Promise<string> {
    try {
      const toast = this.page.locator(SLDS.toastMessage).first();
      await toast.waitFor({ state: 'visible', timeout: 10_000 });
      return (await toast.textContent())?.trim() || '';
    } catch {
      return '';
    }
  }

  async fillLookup(label: string, searchTerm: string): Promise<void> {
    const lookupInput = getFieldByLabel(this.page, label);
    await lookupInput.click();
    await lookupInput.fill(searchTerm);

    const option = this.page.getByRole('option', { name: searchTerm, exact: false }).first();
    await option.waitFor({ state: 'visible', timeout: 10_000 });
    await option.click();
    await waitForSpinner(this.page, 5_000);
  }

  async getVisibleFields(): Promise<string[]> {
    const items = this.page.locator(RECORD_PAGE.layoutItem);
    const fields: string[] = [];
    const count = await items.count();

    for (let i = 0; i < count; i++) {
      const labelEl = items.nth(i).locator(SLDS.formElementLabel).first();
      try {
        const label = await labelEl.textContent({ timeout: 2_000 });
        if (label?.trim()) fields.push(label.trim());
      } catch {
        // skip unlabeled items
      }
    }

    return fields;
  }

  async getSections(): Promise<string[]> {
    const sections = this.page.locator(RECORD_PAGE.section);
    const names: string[] = [];
    const count = await sections.count();

    for (let i = 0; i < count; i++) {
      const heading = sections.nth(i).getByRole('heading').first();
      try {
        const name = await heading.textContent({ timeout: 2_000 });
        if (name?.trim()) names.push(name.trim());
      } catch {
        // skip unnamed sections
      }
    }

    return names;
  }

  async getRelatedLists(): Promise<string[]> {
    const relatedLists = this.page.locator(
      'lst-related-list-single-container, force-related-list-single-container, lst-common-list-internal',
    );
    await relatedLists.first().waitFor({ state: 'visible', timeout: 10_000 }).catch(() => {});
    const names: string[] = [];
    const count = await relatedLists.count();

    for (let i = 0; i < count; i++) {
      const heading = relatedLists.nth(i).getByRole('heading').first();
      try {
        const name = await heading.textContent({ timeout: 2_000 });
        if (name?.trim()) names.push(name.trim());
      } catch {
        // skip
      }
    }

    return [...new Set(names)];
  }

  async getHighlightsFieldValues(): Promise<Record<string, string>> {
    const out: Record<string, string> = {};
    await this.page.locator('records-lwc-highlights-panel').first().waitFor({ state: 'visible', timeout: 10_000 }).catch(() => {});
    const items = this.page.locator(
      `records-highlights-details-item, ${RECORD_PAGE.highlightFields}, force-highlights-details-item`,
    );
    await items.first().waitFor({ state: 'visible', timeout: 5_000 }).catch(() => {});
    const n = await items.count();
    for (let i = 0; i < n; i++) {
      const row = items.nth(i);
      const label = await row.locator('p.slds-text-title, .slds-text-title, dt').first().textContent().catch(() => '');
      const val = await row.locator('p.fieldComponent, dd, lightning-formatted-text').first().textContent().catch(() => '');
      if (label?.trim()) out[label.trim()] = (val || '').trim();
    }
    return out;
  }

  async isHighlightsFieldVisible(label: string): Promise<boolean> {
    const el = this.page
      .locator(`records-highlights-details-item, ${RECORD_PAGE.highlightFields}, force-highlights-details-item`)
      .filter({ hasText: label });
    return el.first().isVisible().catch(() => false);
  }

  async clickClone(): Promise<void> {
    await this.page.getByRole('button', { name: /clone/i }).click();
    await waitForPageReady(this.page);
  }

  async inlineEdit(fieldLabel: string, newValue: string): Promise<void> {
    const field = getRecordField(this.page, fieldLabel);
    await field.locator('button.inline-edit-trigger, button[title="Edit"]').first().click().catch(async () => {
      await this.clickEdit();
    });
    await waitForPageReady(this.page);
    await this.fillField(fieldLabel, newValue);
    await this.clickSave();
  }

  async clickRelatedListNewButton(relatedListName: string): Promise<void> {
    const rl = getRelatedList(this.page, relatedListName);
    await rl.getByRole('button', { name: /new/i }).first().click();
    await waitForPageReady(this.page);
  }

  async getRelatedListRecordCount(relatedListName: string): Promise<number> {
    const rl = getRelatedList(this.page, relatedListName);
    const rows = rl.locator('tbody tr, tr[data-row-key-value]');
    return rows.count();
  }

  async getAvailableActions(): Promise<string[]> {
    const menu = this.page.locator('lightning-button-menu[slot="actions"]').first();
    await menu.click();
    const items = this.page.locator('lightning-menu-item, a.menuitem');
    const n = await items.count();
    const out: string[] = [];
    for (let i = 0; i < n; i++) {
      const t = await items.nth(i).textContent();
      if (t?.trim()) out.push(t.trim());
    }
    await this.page.keyboard.press('Escape');
    return out;
  }

  async clickAction(actionName: string): Promise<void> {
    const menu = this.page.locator('lightning-button-menu[slot="actions"]').first();
    await menu.click();
    await this.page.getByRole('menuitem', { name: actionName }).click();
    await waitForSpinner(this.page);
  }

  async getRecordOwner(): Promise<string> {
    const owner = this.page.locator('[data-field-id="OwnerId"], records-record-layout-item').filter({
      hasText: /owner/i,
    });
    return (await owner.locator('.test-id__field-value').first().textContent().catch(() => ''))?.trim() || '';
  }

  async getFieldHelpText(label: string): Promise<string> {
    await this.ensureDetailsTab();
    const field = getRecordField(this.page, label).first();
    const helpBtn = field.locator(`${LIGHTNING.helptext} button, button[title*="Help"], button:has-text("Help")`).first();
    const btnVisible = await helpBtn.waitFor({ state: 'visible', timeout: 5_000 }).then(() => true).catch(() => false);
    if (btnVisible) {
      await helpBtn.scrollIntoViewIfNeeded().catch(() => {});
      await helpBtn.hover().catch(() => {});
      await helpBtn.focus().catch(() => {});
      const tooltip = this.page
        .locator(
          'lightning-primitive-bubble .slds-popover__body, .slds-popover_tooltip.slds-rise-from-ground .slds-popover__body, [role="tooltip"]:visible',
        )
        .last();
      const tipVisible = await tooltip.waitFor({ state: 'visible', timeout: 4_000 }).then(() => true).catch(() => false);
      if (tipVisible) {
        const text = (await tooltip.textContent())?.trim();
        await helpBtn.blur().catch(() => {});
        await this.page.keyboard.press('Escape').catch(() => {});
        await tooltip.waitFor({ state: 'hidden', timeout: 1_000 }).catch(() => {});
        if (text) return text;
      }
      await helpBtn.blur().catch(() => {});
      const fallbackAttr =
        (await helpBtn.getAttribute('title').catch(() => '')) ||
        (await helpBtn.getAttribute('aria-label').catch(() => ''));
      if (fallbackAttr?.trim()) return fallbackAttr.trim();
    }

    const help = field.locator(LIGHTNING.helptext).first();
    return (await help.getAttribute('title').catch(() => '')) || '';
  }

  async getFieldDefaultValue(
    label: string,
    opts?: { alreadyInNewMode?: boolean },
  ): Promise<string> {
    if (!opts?.alreadyInNewMode) {
      await this.clickEdit();
      await waitForPageReady(this.page);
    }

    const input = getFieldByLabel(this.page, label).first();
    let value = '';
    const inputType = await input.getAttribute('type').catch(() => null);
    const inputRole = await input.getAttribute('role').catch(() => null);
    if (inputType === 'checkbox') {
      value = String(await input.isChecked().catch(() => false));
    } else if (inputRole === 'combobox') {
      const displayText = (await input.textContent().catch(() => ''))?.trim() || '';
      const dataVal = (await input.getAttribute('data-value').catch(() => ''))?.trim() || '';
      if (displayText && displayText !== '--None--') {
        value = displayText;
      } else {
        value = dataVal;
      }
    } else {
      value = await input.inputValue().catch(async () => {
        const dataVal = await input.getAttribute('data-value').catch(() => null);
        if (dataVal) return dataVal.trim();
        return (await input.textContent().catch(() => ''))?.trim() || '';
      });
    }

    if (!opts?.alreadyInNewMode) {
      await this.clickCancel();
    }
    return value || '';
  }

  /**
   * Select one or more options in a Salesforce multi-select picklist (`lightning-dual-listbox`).
   */
  async selectMultiPicklist(label: string, values: readonly string[]): Promise<void> {
    const dualListbox = this.page
      .locator(LIGHTNING.dualListbox, { has: this.page.getByText(label, { exact: false }) })
      .first();
    await dualListbox.waitFor({ state: 'visible', timeout: 10_000 });
    for (const val of values) {
      const option = dualListbox
        .locator('div[role="option"]', { has: this.page.getByText(val, { exact: true }) })
        .first();
      await option.waitFor({ state: 'visible', timeout: 5_000 });
      await option.click();
    }
    await dualListbox.locator('button[title*="Move selection to"], button[title*="Move to Chosen"]').first().click();
    await waitForSpinner(this.page, 5_000);
  }

  /**
   * Enter content into a Salesforce rich text editor (`lightning-input-rich-text`).
   */
  async fillRichText(label: string, value: string): Promise<void> {
    const richText = this.page
      .locator(LIGHTNING.richTextEditor, { has: this.page.getByText(label, { exact: false }) })
      .first();
    await richText.waitFor({ state: 'visible', timeout: 10_000 });
    const editor = richText.locator('[contenteditable="true"], .ql-editor').first();
    await editor.click();
    await editor.fill(value);
  }
}
