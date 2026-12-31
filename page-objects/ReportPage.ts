/**
 * ReportPage — Lightning Report & Dashboard Page Object.
 * Hardened adaptation from Sf-Spec-Kit (uses IframeEngine + deterministic waits, zero waitForTimeout).
 */

import type { Page } from '@playwright/test';
import { IframeEngine } from '../utils/iframe-engine';
import { retryAction, waitForPageReady, waitForSpinner } from '../utils/sf-helpers';

export class ReportPage {
  constructor(private page: Page) {}

  async openReport(reportId: string): Promise<void> {
    await this.page.goto(`/lightning/r/Report/${reportId}/view`, { waitUntil: 'domcontentloaded' });
    await waitForPageReady(this.page);
  }

  async runReport(): Promise<void> {
    await retryAction(async () => {
      const runBtn = await IframeEngine.findVisibleLocator(this.page, async (root) =>
        root.getByRole('button', { name: /^run$/i }).first(),
      );
      await runBtn.click();
      await waitForSpinner(this.page, 60_000);
    }, 2, 1_000);
  }

  async getReportTitle(): Promise<string> {
    const title = await IframeEngine.findVisibleLocator(this.page, async (root) =>
      root.locator('h1, [class*="report-header"] span, analytics-reporting-report-header h1').first(),
    );
    return ((await title.textContent().catch(() => '')) || '').trim();
  }

  async getRowCount(): Promise<number> {
    const countEl = await IframeEngine.findVisibleLocator(this.page, async (root) =>
      root.locator('span[class*="rowCount"], [class*="recordCount"], analytics-reporting-status span').first(),
    );
    const text = ((await countEl.textContent().catch(() => '')) || '').trim();
    const match = text.match(/[\d,]+/);
    return match ? Number.parseInt(match[0].replace(/,/g, ''), 10) : 0;
  }

  async getColumnHeaders(): Promise<string[]> {
    const table = await IframeEngine.findVisibleLocator(this.page, async (root) =>
      root.locator('table[class*="report"], analytics-reporting-data-table, table[role="grid"]').first(),
    );
    const headers = table.locator('th');
    const out: string[] = [];
    const n = await headers.count();
    for (let i = 0; i < n; i++) {
      const t = await headers.nth(i).textContent();
      if (t?.trim()) out.push(t.trim());
    }
    return out;
  }

  async getCellValue(rowIndex: number, columnName: string): Promise<string> {
    const table = await IframeEngine.findVisibleLocator(this.page, async (root) =>
      root.locator('table[class*="report"], analytics-reporting-data-table, table[role="grid"]').first(),
    );
    const headers = table.locator('th');
    const headerCount = await headers.count();
    let colIndex = -1;
    for (let i = 0; i < headerCount; i++) {
      const text = await headers.nth(i).textContent();
      if (text?.trim().includes(columnName)) {
        colIndex = i;
        break;
      }
    }
    if (colIndex === -1) return '';
    const cell = table.locator('tbody tr').nth(rowIndex).locator('td').nth(colIndex);
    return ((await cell.textContent().catch(() => '')) || '').trim();
  }

  async openDashboard(dashboardId: string): Promise<void> {
    await this.page.goto(`/lightning/r/Dashboard/${dashboardId}/view`, { waitUntil: 'domcontentloaded' });
    await waitForPageReady(this.page);
  }

  async refreshDashboard(): Promise<void> {
    await retryAction(async () => {
      const refreshBtn = await IframeEngine.findVisibleLocator(this.page, async (root) =>
        root.getByRole('button', { name: /refresh/i }).first(),
      );
      await refreshBtn.click();
      await waitForSpinner(this.page, 60_000);
    }, 2, 1_000);
  }

  async getDashboardComponentTitles(): Promise<string[]> {
    const container = await IframeEngine.findVisibleLocator(this.page, async (root) =>
      root.locator('article[class*="dashboard"], [class*="dashboardComponent"], analytics-dashboard-widget').first(),
    );
    const parent = container.locator('..');
    const titles = parent.locator('h2, header, span[class*="title"]');
    const out: string[] = [];
    const n = await titles.count();
    for (let i = 0; i < n; i++) {
      const t = await titles.nth(i).textContent();
      if (t?.trim()) out.push(t.trim());
    }
    return out;
  }
}
