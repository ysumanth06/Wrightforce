import type { Locator, Page } from '@playwright/test';
import { LIGHTNING } from './selectors';

export type SelectorTier = 1 | 2 | 3;

export interface ResilientLocatorResult {
  locator: Locator;
  tier: SelectorTier;
}

const degradationLog: { label: string; from: SelectorTier; to: SelectorTier }[] = [];

/**
 * Tier 1: getByLabel — Tier 2: lightning-input near label — Tier 3: SLDS form row.
 */
export function resilientFieldLocator(page: Page, fieldLabel: string): ResilientLocatorResult {
  const t1 = page.getByLabel(fieldLabel, { exact: false });
  return { locator: t1, tier: 1 };
}

export async function findResilientField(
  page: Page,
  fieldLabel: string,
): Promise<ResilientLocatorResult> {
  const t1 = page.getByLabel(fieldLabel, { exact: false });
  try {
    if ((await t1.count()) > 0) {
      return { locator: t1.first(), tier: 1 };
    }
  } catch {
    /* continue */
  }

  const t2 = page.locator(LIGHTNING.input).filter({
    has: page.getByText(fieldLabel, { exact: false }),
  });
  if ((await t2.count()) > 0) {
    degradationLog.push({ label: fieldLabel, from: 1, to: 2 });
    return { locator: t2.first(), tier: 2 };
  }

  const t3 = page.locator('.slds-form-element').filter({
    has: page.getByText(fieldLabel, { exact: false }),
  });
  degradationLog.push({ label: fieldLabel, from: 1, to: 3 });
  return { locator: t3.first(), tier: 3 };
}

export function getSelectorHealthSummary(): string {
  if (degradationLog.length === 0) {
    return 'Selector health: all tier-1 (role-based).';
  }
  const lines = degradationLog.map((d) => `  "${d.label}": tier ${d.from}→${d.to}`);
  degradationLog.length = 0;
  return `Selector degradation (this run):\n${lines.join('\n')}`;
}

export function clearSelectorHealthLog(): void {
  degradationLog.length = 0;
}
