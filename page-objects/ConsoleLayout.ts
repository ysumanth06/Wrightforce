/**
 * ConsoleLayout — Service Console / Sales Console Workspace Tab Page Object.
 * Hardened adaptation from Sf-Spec-Kit (zero waitForTimeout, deterministic waits).
 */

import type { Page } from '@playwright/test';
import { retryAction, waitForPageReady } from '../utils/sf-helpers';

export class ConsoleLayout {
  constructor(private page: Page) {}

  async getOpenTabs(): Promise<string[]> {
    const tabs = this.page.locator(
      'one-workspace-tab-item, li[role="presentation"] a[role="tab"], one-tab-item',
    );
    const out: string[] = [];
    const n = await tabs.count();
    for (let i = 0; i < n; i++) {
      const t = (await tabs.nth(i).getAttribute('title')) || (await tabs.nth(i).textContent());
      if (t?.trim()) out.push(t.trim());
    }
    return out;
  }

  async switchToTab(tabTitle: string): Promise<void> {
    await retryAction(async () => {
      const tab = this.page
        .locator('one-workspace-tab-item, li[role="presentation"] a[role="tab"], one-tab-item')
        .filter({ hasText: tabTitle })
        .first();
      await tab.waitFor({ state: 'visible', timeout: 10_000 });
      await tab.click();
      await waitForPageReady(this.page);
    }, 2, 500);
  }

  async closeTab(tabTitle: string): Promise<void> {
    await retryAction(async () => {
      const tabItem = this.page
        .locator('one-workspace-tab-item, li[role="presentation"]')
        .filter({ hasText: tabTitle })
        .first();
      const closeBtn = tabItem
        .locator('button[title*="Close"], button[aria-label*="Close"], lightning-button-icon[title*="Close"]')
        .first();
      await closeBtn.waitFor({ state: 'visible', timeout: 5_000 });
      await closeBtn.click();
      await waitForPageReady(this.page);
    }, 2, 500);
  }

  async closeAllTabs(): Promise<void> {
    const firstTab = this.page.locator('one-workspace-tab-item, li[role="presentation"] a[role="tab"]').first();
    if (!(await firstTab.isVisible().catch(() => false))) return;

    await firstTab.click({ button: 'right' });
    const closeAll = this.page.getByRole('menuitem', { name: /close all/i }).first();
    if (await closeAll.isVisible({ timeout: 2_000 }).catch(() => false)) {
      await closeAll.click();
      await waitForPageReady(this.page);
    } else {
      await this.page.keyboard.press('Escape');
    }
  }

  async getActiveTabTitle(): Promise<string> {
    const active = this.page
      .locator(
        'one-workspace-tab-item[aria-selected="true"], a[role="tab"][aria-selected="true"], one-tab-item[aria-selected="true"]',
      )
      .first();
    return ((await active.getAttribute('title')) || (await active.textContent()) || '').trim();
  }

  async isUtilityBarVisible(): Promise<boolean> {
    return this.page
      .locator('one-utility-bar, [class*="utilityBarContainer"]')
      .first()
      .isVisible()
      .catch(() => false);
  }

  async openUtilityItem(utilityName: string): Promise<void> {
    await retryAction(async () => {
      const item = this.page
        .locator('one-utility-bar-item, button[class*="utilitybar"], [class*="utilityBarItem"]')
        .filter({ hasText: utilityName })
        .first();
      await item.waitFor({ state: 'visible', timeout: 10_000 });
      await item.click();
      await this.page
        .locator('div.oneUtilityBarPanel, [class*="utilityBarPanel"]')
        .first()
        .waitFor({ state: 'visible', timeout: 5_000 })
        .catch(() => {});
    }, 2, 500);
  }

  async closeUtilityPanel(): Promise<void> {
    const minimize = this.page
      .locator('button[title="Minimize window"], button[aria-label*="Minimize"], button[title="Minimize"]')
      .first();
    if (await minimize.isVisible().catch(() => false)) {
      await minimize.click();
    }
  }

  async getUtilityBarItems(): Promise<string[]> {
    const items = this.page.locator('one-utility-bar-item button, button[class*="utilitybar"]');
    const out: string[] = [];
    const n = await items.count();
    for (let i = 0; i < n; i++) {
      const t = await items.nth(i).textContent();
      if (t?.trim()) out.push(t.trim());
    }
    return out;
  }

  async isSplitViewOpen(): Promise<boolean> {
    return this.page
      .locator('split-view-list, [class*="splitView"], one-split-view')
      .first()
      .isVisible()
      .catch(() => false);
  }

  async toggleSplitView(): Promise<void> {
    await retryAction(async () => {
      const toggle = this.page
        .locator('button[title*="Split View"], button[aria-label*="Split View"]')
        .first();
      await toggle.waitFor({ state: 'visible', timeout: 10_000 });
      await toggle.click();
      await waitForPageReady(this.page);
    }, 2, 500);
  }
}
