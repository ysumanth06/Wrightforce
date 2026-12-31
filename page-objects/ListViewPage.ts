import type { Page } from '@playwright/test';
import { waitForPageReady, waitForSpinner } from '../utils/sf-helpers';
import { LIST_VIEW } from '../utils/selectors';

export class ListViewPage {
  constructor(private page: Page) {}

  async selectListView(name: string): Promise<void> {
    const listViewButton = this.page.locator('button.slds-button[title]').filter({
      has: this.page.locator('span.triggerLinkText'),
    }).first();

    await listViewButton.click();
    await this.page.getByRole('option', { name, exact: false }).click();
    await waitForSpinner(this.page);
    await waitForPageReady(this.page);
  }

  async getRowCount(): Promise<number> {
    try {
      const rows = this.page.locator('table tbody tr, lightning-datatable tbody tr');
      await rows.first().waitFor({ state: 'visible', timeout: 10_000 });
      return await rows.count();
    } catch {
      return 0;
    }
  }

  async openRecord(index: number): Promise<void> {
    const link = this.page.locator('table tbody tr th a, table tbody tr td:first-child a').nth(index);
    await link.click();
    await waitForPageReady(this.page);
  }

  async openRecordByName(name: string): Promise<void> {
    const link = this.page.getByRole('link', { name, exact: false }).first();
    await link.click();
    await waitForPageReady(this.page);
  }

  async searchFor(term: string): Promise<void> {
    const searchInput = this.page.locator(
      `${LIST_VIEW.searchInput} input, input[placeholder*="Search"]`
    ).first();
    await searchInput.click();
    await searchInput.fill(term);
    await this.page.keyboard.press('Enter');
    await waitForSpinner(this.page);
    await waitForPageReady(this.page);
  }

  async getCurrentListViewName(): Promise<string> {
    try {
      const viewName = this.page.locator(
        'h1 span.triggerLinkText, lst-list-view-manager-header h1 span'
      ).first();
      return (await viewName.textContent({ timeout: 5_000 }))?.trim() || '';
    } catch {
      return '';
    }
  }

  async getColumnHeaders(): Promise<string[]> {
    const headers: string[] = [];
    const ths = this.page.locator('table thead th');
    const count = await ths.count();

    for (let i = 0; i < count; i++) {
      const text = await ths.nth(i).textContent();
      if (text?.trim()) headers.push(text.trim());
    }

    return headers;
  }

  async clickNewButton(): Promise<void> {
    const newBtn = this.page.getByRole('button', { name: 'New' }).first();
    await newBtn.click();
    await waitForPageReady(this.page);
  }

  async isNewButtonVisible(): Promise<boolean> {
    try {
      const newBtn = this.page.getByRole('button', { name: 'New' }).first();
      return await newBtn.isVisible({ timeout: 5_000 });
    } catch {
      return false;
    }
  }
}
