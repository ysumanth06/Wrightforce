import type { Page } from '@playwright/test';

const installed = new WeakSet<Page>();

export const POPUP_HANDLER_NAMES = [
  'session-timeout',
  'setup-assistant-and-tours',
  'go-mobile-prompt',
  'consent-banner',
  'embedded-chat',
] as const;

/**
 * Best-effort automatic dismissal of common Lightning / product interruptions
 * (session reminder, Setup Assistant, Guidance Center, "Go Mobile", consent banners, chat).
 *
 * Uses Playwright's native `page.addLocatorHandler()` (v1.42+) so mid-test popups are
 * automatically dismissed before Playwright retries any blocked click/fill action, plus a
 * `load`-event pass for non-blocking banners. Safe to call once per page.
 */
export async function installPopupHandler(page: Page): Promise<void> {
  if (installed.has(page)) return;
  installed.add(page);

  if (typeof page.addLocatorHandler === 'function') {
    const sessionContinue = page.getByRole('button', { name: /continue|extend session/i }).first();
    await page.addLocatorHandler(sessionContinue, async (btn) => {
      await btn.click().catch(() => {});
      console.warn('[popup-handler] Auto-dismissed session reminder modal');
    });

    const setupAssistant = page
      .locator(
        '.forceSetupAssistantDialog button, [data-aura-class="forceSetupAssistant"] button.slds-button, [class*="guidanceCenter"] button[title="Close"]',
      )
      .first();
    await page.addLocatorHandler(setupAssistant, async (btn) => {
      await btn.click().catch(() => {});
      console.warn('[popup-handler] Auto-dismissed setup assistant / guidance modal');
    });

    const goMobileClose = page
      .locator(
        '[class*="goMobile"] button[title="Close"], [class*="takeThisPage"] button[title="Close"], .slds-modal__container:has-text("Take This Page Anywhere") button[title="Close"]',
      )
      .first();
    await page.addLocatorHandler(goMobileClose, async (btn) => {
      await btn.click().catch(() => {});
      console.warn('[popup-handler] Auto-dismissed Go Mobile prompt');
    });

    const consent = page
      .locator('[class*="consent"] button, [class*="cookie"] button')
      .filter({ hasText: /accept|agree|ok/i })
      .first();
    await page.addLocatorHandler(consent, async (btn) => {
      await btn.click().catch(() => {});
      console.warn('[popup-handler] Auto-dismissed consent / cookie banner');
    });

    const chat = page
      .locator(
        '[class*="embeddedService"] [title="Minimize"], [class*="snapins"] button[aria-label="Minimize"]',
      )
      .first();
    await page.addLocatorHandler(chat, async (btn) => {
      await btn.click().catch(() => {});
      console.warn('[popup-handler] Auto-minimized chat widget');
    });
  }

  if (typeof page.on === 'function') {
    page.on('load', async () => {
      try {
        await dismissBlockingModals(page);
      } catch {
        /* ignore */
      }
    });
  }
}

export async function dismissBlockingModals(page: Page): Promise<void> {
  const sessionContinue = page.getByRole('button', { name: /continue|extend session/i });
  if (await sessionContinue.first().isVisible().catch(() => false)) {
    await sessionContinue.first().click().catch(() => {});
    console.warn('[popup-handler] Dismissed session reminder modal');
  }

  const dismissTour = page.locator(
    '.forceSetupAssistantDialog button, [data-aura-class="forceSetupAssistant"] button.slds-button',
  );
  if (await dismissTour.first().isVisible().catch(() => false)) {
    await dismissTour.first().click().catch(() => {});
    console.warn('[popup-handler] Dismissed setup assistant / tour');
  }

  const consent = page.locator('[class*="consent"] button, [class*="cookie"] button').filter({
    hasText: /accept|agree|ok/i,
  });
  if (await consent.first().isVisible().catch(() => false)) {
    await consent.first().click().catch(() => {});
    console.warn('[popup-handler] Dismissed consent / cookie banner');
  }

  const chat = page.locator('[class*="embeddedService"] [title="Minimize"], [class*="snapins"] button[aria-label="Minimize"]');
  if (await chat.first().isVisible().catch(() => false)) {
    await chat.first().click().catch(() => {});
    console.warn('[popup-handler] Minimized chat widget');
  }
}
