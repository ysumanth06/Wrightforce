/**
 * Cross-Iframe Locator Traversal Engine (adapted from Sf-Spec-Kit `iframe-engine.ts`).
 * Evaluates a locator strategy against the main document first (fast path for LWC/Aura),
 * then traverses all attached iframes (Visualforce, Setup, Canvas apps).
 */

import type { Frame, Locator, Page } from '@playwright/test';

export class IframeEngine {
  static async findVisibleLocator(
    page: Page,
    locatorStrategy: (root: Page | Frame) => Promise<Locator | null>,
    perFrameTimeoutMs = 250,
  ): Promise<Locator> {
    // 1. Main document fast path
    try {
      const mainLocator = await locatorStrategy(page);
      if (mainLocator && (await mainLocator.first().isVisible({ timeout: perFrameTimeoutMs }).catch(() => false))) {
        return mainLocator.first();
      }
    } catch {
      // Fall through to iframes
    }

    // 2. Traverse attached nested iframes
    const mainFrame = page.mainFrame();
    for (const frame of page.frames()) {
      if (frame === mainFrame) continue;
      try {
        const frameLocator = await locatorStrategy(frame);
        if (frameLocator && (await frameLocator.first().isVisible({ timeout: perFrameTimeoutMs }).catch(() => false))) {
          return frameLocator.first();
        }
      } catch {
        // Continue searching remaining frames
      }
    }

    // 3. Fallback to main page locator so Playwright handles native timeouts/errors
    return (await locatorStrategy(page)) || page.locator('body');
  }
}
