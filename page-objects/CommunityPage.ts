import type { Page } from '@playwright/test';
import { waitForPageReady } from '../utils/sf-helpers';

/**
 * Experience Cloud / community pages (path often /s/...).
 */
export class CommunityPage {
  constructor(private page: Page) {}

  async gotoCommunityPath(baseUrl: string, path: string): Promise<void> {
    const url = path.startsWith('http') ? path : `${baseUrl.replace(/\/$/, '')}${path.startsWith('/') ? '' : '/'}${path}`;
    await this.page.goto(url, { waitUntil: 'domcontentloaded' });
    await waitForPageReady(this.page);
  }

  async getHeaderLinks(): Promise<string[]> {
    const links = this.page.locator('header a, .themeHeader a');
    const n = await links.count();
    const out: string[] = [];
    for (let i = 0; i < n; i++) {
      const t = await links.nth(i).textContent();
      if (t?.trim()) out.push(t.trim());
    }
    return out;
  }

  async isLoggedInGreetingVisible(): Promise<boolean> {
    return this.page.getByText(/welcome|hello/i).first().isVisible().catch(() => false);
  }
}
