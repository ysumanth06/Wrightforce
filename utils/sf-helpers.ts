import type { Page, Locator } from '@playwright/test';
import * as path from 'path';
import * as fs from 'fs';
import { getQaScreenshotMaskSelectors } from './qa-config';

const SCREENSHOT_DIR = path.resolve(__dirname, '..', 'screenshots');

export function buildSalesforceUrl(baseUrl: string, relativePath: string): string {
  const normalizedBase = baseUrl.replace(/\/$/, '');
  if (!normalizedBase) {
    throw new Error('Salesforce base URL is not configured.');
  }

  const normalizedPath = relativePath.startsWith('/') ? relativePath : `/${relativePath}`;
  return new URL(normalizedPath, `${normalizedBase}/`).toString();
}

function resolveSalesforceBaseUrl(page: Page): string {
  const currentUrl = page.url();
  if (currentUrl && currentUrl !== 'about:blank') {
    try {
      return new URL(currentUrl).origin;
    } catch {
      // fall back to environment configuration
    }
  }

  return process.env.E2E_JWT_INSTANCE_URL?.replace(/\/$/, '') || '';
}

export async function waitForSpinner(page: Page, timeout = 30_000): Promise<void> {
  const spinner = page.locator('lightning-spinner');
  try {
    await spinner.first().waitFor({ state: 'visible', timeout: 3_000 });
    await spinner.first().waitFor({ state: 'hidden', timeout });
  } catch {
    // spinner never appeared or already gone
  }
}

export async function waitForPageReady(page: Page, timeout = 30_000): Promise<void> {
  await waitForSpinner(page, timeout);

  await page.waitForLoadState('domcontentloaded');

  try {
    await page.waitForSelector(
      'records-record-layout-section, lightning-tab-bar, flowruntime-flow, ' +
      'lst-list-view-manager-header, force-highlights-details-item',
      { state: 'visible', timeout: 15_000 }
    );
  } catch {
    // page may not have standard Lightning components
  }

  await waitForSpinner(page, 5_000);
}

export async function getToastMessage(page: Page, timeout = 10_000): Promise<string> {
  const toast = page.locator('lightning-primitive-icon').locator('..').locator('..');
  const forceToast = page.locator('force-aloha-page .toastMessage, div.toastContent .toastMessage');

  try {
    const toastContainer = page.locator('.toastMessage, lightning-primitive-icon').first();
    await toastContainer.waitFor({ state: 'visible', timeout });
  } catch {
    return '';
  }

  try {
    const msg = await forceToast.first().textContent({ timeout: 3_000 });
    return msg?.trim() || '';
  } catch {
    return '';
  }
}

export async function dismissToast(page: Page): Promise<void> {
  try {
    const closeBtn = page.locator('lightning-button-icon[title="Close"]').first();
    if (await closeBtn.isVisible({ timeout: 2_000 })) {
      await closeBtn.click();
    }
  } catch {
    // no toast to dismiss
  }
}

export async function retryAction<T>(
  fn: () => Promise<T>,
  maxRetries = 3,
  baseDelayMs = 1_000
): Promise<T> {
  let lastError: Error | undefined;
  for (let attempt = 0; attempt < maxRetries; attempt++) {
    try {
      return await fn();
    } catch (err) {
      lastError = err as Error;
      if (attempt < maxRetries - 1) {
        const delay = baseDelayMs * Math.pow(2, attempt);
        await new Promise((r) => setTimeout(r, delay));
      }
    }
  }
  throw lastError;
}

export async function captureScreenshot(
  page: Page,
  name: string,
  subfolder?: string,
  options?: { fullPage?: boolean; mask?: Locator[] },
): Promise<string> {
  const baseDir = process.env.QA_SCREENSHOTS_DIR?.trim()
    ? path.resolve(process.env.QA_SCREENSHOTS_DIR.trim())
    : SCREENSHOT_DIR;
  const dir = subfolder ? path.join(baseDir, subfolder) : baseDir;
  if (!fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true });
  }

  const timestamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
  const safeName = name.replace(/[^a-zA-Z0-9_-]/g, '_');
  const filename = `${safeName}_${timestamp}.png`;
  const filepath = path.join(dir, filename);

  // Bounded viewport by default (HC-10) to avoid capturing unintended PHI/PII outside focus area
  const fullPage =
    options?.fullPage ?? (process.env.QA_FULL_PAGE_SCREENSHOTS?.trim().toLowerCase() === 'true');
  const configMaskSelectors = getQaScreenshotMaskSelectors();
  const maskLocators: Locator[] = [
    ...(options?.mask || []),
    ...configMaskSelectors.map((sel) => page.locator(sel)),
  ];
  await page.screenshot({
    path: filepath,
    fullPage,
    ...(maskLocators.length > 0 ? { mask: maskLocators } : {}),
  });
  return filepath;
}

export async function waitForToast(page: Page, timeout = 10_000): Promise<string> {
  try {
    const toastMsg = page.locator('.toastMessage').first();
    await toastMsg.waitFor({ state: 'visible', timeout });
    return (await toastMsg.textContent())?.trim() || '';
  } catch {
    return '';
  }
}

export async function navigateToRecordPage(page: Page, recordId: string): Promise<void> {
  const baseUrl = resolveSalesforceBaseUrl(page);
  await page.goto(buildSalesforceUrl(baseUrl, `/lightning/r/${recordId}/view`), {
    waitUntil: 'domcontentloaded',
  });
  await waitForPageReady(page);
}

export async function navigateToObjectHome(page: Page, objectApiName: string): Promise<void> {
  const baseUrl = resolveSalesforceBaseUrl(page);
  await page.goto(buildSalesforceUrl(baseUrl, `/lightning/o/${objectApiName}/list`), {
    waitUntil: 'domcontentloaded',
  });
  await waitForPageReady(page);
}

export async function navigateToNewRecord(page: Page, objectApiName: string, recordTypeId?: string): Promise<void> {
  let url = `/lightning/o/${objectApiName}/new`;
  if (recordTypeId) {
    url += `?recordTypeId=${recordTypeId}`;
  }
  const baseUrl = resolveSalesforceBaseUrl(page);
  await page.goto(buildSalesforceUrl(baseUrl, url), { waitUntil: 'domcontentloaded' });
  await waitForPageReady(page);
}

export async function openFlowInBrowser(page: Page, flowApiName: string): Promise<void> {
  const baseUrl = resolveSalesforceBaseUrl(page);
  await page.goto(buildSalesforceUrl(baseUrl, `/flow/${flowApiName}`), {
    waitUntil: 'domcontentloaded',
  });
  await waitForPageReady(page);
}

export function qaPrefix(): string {
  return process.env.QA_PREFIX || 'QA';
}

export function testRecordName(baseName: string): string {
  return `${qaPrefix()}-${baseName}`;
}
