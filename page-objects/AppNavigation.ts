import type { Page } from '@playwright/test';
import { waitForPageReady, waitForSpinner } from '../utils/sf-helpers';
import { getNavBarTabs, getNavBarTab } from '../utils/selectors';

export class AppNavigation {
  constructor(private page: Page) {}

  async getVisibleTabs(): Promise<string[]> {
    const tabs = getNavBarTabs(this.page);
    const names: string[] = [];
    const count = await tabs.count();

    for (let i = 0; i < count; i++) {
      const link = tabs.nth(i).locator('a').first();
      try {
        const title = await link.getAttribute('title', { timeout: 2_000 });
        if (title?.trim()) names.push(title.trim());
      } catch {
        const text = await tabs.nth(i).textContent();
        if (text?.trim()) names.push(text.trim());
      }
    }

    return names;
  }

  async isTabVisible(name: string): Promise<boolean> {
    try {
      const tab = getNavBarTab(this.page, name);
      return await tab.isVisible({ timeout: 5_000 });
    } catch {
      return false;
    }
  }

  async clickTab(name: string): Promise<void> {
    const tab = getNavBarTab(this.page, name);
    await tab.locator('a').first().click();
    await waitForPageReady(this.page);
  }

  async switchApp(appName: string): Promise<void> {
    const appLauncher = this.page.locator('button.slds-button[title="App Launcher"]').first();
    await appLauncher.click();

    const searchInput = this.page.locator('input[placeholder*="Search apps"]').first();
    await searchInput.waitFor({ state: 'visible', timeout: 10_000 });
    await searchInput.fill(appName);

    const appLink = this.page.getByRole('link', { name: appName, exact: false }).first();
    await appLink.waitFor({ state: 'visible', timeout: 10_000 });
    await appLink.click();
    await waitForSpinner(this.page);
    await waitForPageReady(this.page);
  }

  async getCurrentApp(): Promise<string> {
    try {
      const appName = this.page.locator(
        '.appName .slds-truncate, one-app-launcher-header .slds-truncate'
      ).first();
      return (await appName.textContent({ timeout: 5_000 }))?.trim() || '';
    } catch {
      return '';
    }
  }

  async openAppLauncherSearchResult(searchTerm: string): Promise<void> {
    const appLauncher = this.page.getByRole('button', { name: 'App Launcher' }).first();
    await appLauncher.click();

    const searchInput = this.page.locator('input[placeholder*="Search apps"]').first();
    await searchInput.waitFor({ state: 'visible', timeout: 10_000 });
    await searchInput.fill(searchTerm);

    const result = this.page.getByRole('option', { name: searchTerm, exact: false }).first();
    await result.waitFor({ state: 'visible', timeout: 10_000 });
    await result.click();
    await waitForPageReady(this.page);
  }

  /**
   * Open the App Launcher, search the label in "All Items", check for an exact result,
   * then close the launcher without navigating. Independent of whether the tab is pinned.
   */
  async isTabAvailableInAppLauncher(tabLabel: string): Promise<boolean> {
    // With worker-scoped sessions, fresh tabs start at about:blank; navigate to Lightning Home if needed.
    if (!this.page.url() || this.page.url() === 'about:blank') {
      await this.page.goto('/lightning/page/home', { waitUntil: 'domcontentloaded' });
    }
    await waitForSpinner(this.page, 10_000);

    // Dismiss any Salesforce walkthrough / guidance dialog blocking the nav header
    const guidanceClose = this.page
      .locator('dialog button[title="Close"], [role="dialog"] button:has-text("Close")')
      .first();
    if (await guidanceClose.isVisible().catch(() => false)) {
      await guidanceClose.click().catch(() => {});
    }

    const appLauncher = this.page.getByRole('button', { name: 'App Launcher' }).first();
    await appLauncher.waitFor({ state: 'visible', timeout: 15_000 });
    await appLauncher.click();

    const searchInput = this.page.getByPlaceholder(/search apps/i).first();
    const opened = await searchInput
      .waitFor({ state: 'visible', timeout: 10_000 })
      .then(() => true)
      .catch(() => false);
    if (!opened) {
      await this.page.keyboard.press('Escape').catch(() => {});
      await appLauncher.click();
      await searchInput.waitFor({ state: 'visible', timeout: 10_000 });
    }

    await searchInput.fill(tabLabel);

    const container = this.page.locator('one-app-launcher-menu, one-app-launcher-modal').first();
    const escaped = tabLabel.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const exactRegex = new RegExp(`^\\s*${escaped}\\s*$`, 'i');

    const itemLocator = container
      .locator('[role="option"], one-app-launcher-menu-item a, one-app-launcher-tab-item a, a.al-menu-item')
      .filter({ hasText: exactRegex })
      .first();

    let visible = await itemLocator
      .waitFor({ state: 'visible', timeout: 8_000 })
      .then(() => true)
      .catch(() => false);

    if (!visible) {
      const texts = await container
        .locator('[role="option"], one-app-launcher-menu-item a, one-app-launcher-tab-item a')
        .allInnerTexts()
        .catch(() => []);
      visible = texts.some((t) => t.trim().toLowerCase() === tabLabel.trim().toLowerCase());
    }

    await this.page.keyboard.press('Escape').catch(() => {});
    return visible;
  }
}
