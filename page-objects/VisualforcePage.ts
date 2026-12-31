import type { Page, FrameLocator } from '@playwright/test';

/**
 * Visualforce inside Lightning iframe.
 */
export class VisualforcePage {
  constructor(private page: Page) {}

  frame(vfUrlPart: string): FrameLocator {
    return this.page.frameLocator(`iframe[src*="${vfUrlPart}"]`);
  }

  async fillInput(vfPart: string, fieldIdSuffix: string, value: string): Promise<void> {
    await this.frame(vfPart).locator(`input[id$="${fieldIdSuffix}"]`).fill(value);
  }

  async selectOption(vfPart: string, fieldIdSuffix: string, label: string): Promise<void> {
    await this.frame(vfPart).locator(`select[id$="${fieldIdSuffix}"]`).selectOption({ label });
  }

  async clickCommandButton(vfPart: string, buttonLabel: string): Promise<void> {
    await this.frame(vfPart).locator(`input[type="submit"][value="${buttonLabel}"]`).click();
  }

  async getApexMessages(vfPart: string): Promise<string[]> {
    const msgs = this.frame(vfPart).locator('.messageText, .errorMsg');
    const n = await msgs.count();
    const out: string[] = [];
    for (let i = 0; i < n; i++) {
      const t = await msgs.nth(i).textContent();
      if (t?.trim()) out.push(t.trim());
    }
    return out;
  }
}
