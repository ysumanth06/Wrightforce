import * as dotenv from 'dotenv';
import * as path from 'path';
dotenv.config({ path: path.resolve(__dirname, '..', '.env') });

import { authenticateNewContext } from '../utils/auth';
import { launchGoogleChromeOnly } from '../utils/launch-chrome';
import { buildSalesforceUrl, waitForPageReady } from '../utils/sf-helpers';
import { RECORD_PAGE, SLDS, LIGHTNING } from '../utils/selectors';

interface ExploreOptions {
  object: string;
  profile: string;
  recordId?: string;
}

function parseArgs(): ExploreOptions {
  const args = process.argv.slice(2);
  const options: ExploreOptions = {
    object: 'Account',
    profile: 'System Administrator',
  };

  for (let i = 0; i < args.length; i++) {
    switch (args[i]) {
      case '--object':
        options.object = args[++i] || 'Account';
        break;
      case '--profile':
      case '--persona':
        options.profile = args[++i] || 'System Administrator';
        break;
      case '--record':
        options.recordId = args[++i];
        break;
    }
  }

  return options;
}

async function main(): Promise<void> {
  const options = parseArgs();

  console.log('╔══════════════════════════════════════════════════╗');
  console.log('║   Proof - Page Explorer                          ║');
  console.log('╚══════════════════════════════════════════════════╝');
  console.log(`Object: ${options.object}`);
  console.log(`Profile: ${options.profile}`);

  const browser = await launchGoogleChromeOnly({ headless: true });

  try {
    const { page, conn } = await authenticateNewContext(browser, options.profile);

    let recordId = options.recordId;
    if (!recordId) {
      console.log(`\nQuerying for a ${options.object} record...`);
      const result = await conn.query<{ Id: string }>(`SELECT Id FROM ${options.object} LIMIT 1`);
      if (result.records.length === 0) {
        console.log(`No ${options.object} records found. Create one first.`);
        await browser.close();
        return;
      }
      recordId = result.records[0].Id;
    }

    console.log(`\nOpening record: ${recordId}`);
    await page.goto(buildSalesforceUrl(conn.instanceUrl, `/lightning/r/${options.object}/${recordId}/view`), {
      waitUntil: 'domcontentloaded',
    });
    await waitForPageReady(page);

    console.log('\n--- PAGE STRUCTURE ---\n');

    const sections = await page.locator(RECORD_PAGE.section).all();
    for (const section of sections) {
      const heading = await section.locator('h3, h2, [class*="header"]').first().textContent().catch(() => 'Unnamed Section');
      console.log(`\n📂 Section: ${heading?.trim()}`);

      const items = await section.locator(RECORD_PAGE.layoutItem).all();
      for (const item of items) {
        const label = await item.locator(SLDS.formElementLabel).first().textContent().catch(() => null);
        if (!label?.trim()) continue;

        const hasOutput = await item.locator(`${LIGHTNING.outputField}, lightning-formatted-text, lightning-formatted-url`).count();
        const value = hasOutput > 0
          ? await item.locator(`${LIGHTNING.outputField}, lightning-formatted-text, lightning-formatted-url`).first().textContent().catch(() => '')
          : '';

        console.log(`  📋 ${label.trim()}: ${value?.trim() || '(empty)'}`);
      }
    }

    console.log('\n--- EDIT MODE FIELDS ---\n');
    try {
      const editBtn = page.locator('button[name="Edit"]').first();
      if (await editBtn.isVisible({ timeout: 3_000 })) {
        await editBtn.click();
        await waitForPageReady(page);

        const inputs = await page.locator(`${LIGHTNING.input}, ${LIGHTNING.combobox}, ${LIGHTNING.textarea}, ${LIGHTNING.datepicker}, ${LIGHTNING.lookup}`).all();
        for (const input of inputs) {
          const label = await input.locator('label, .slds-form-element__label').first().textContent().catch(() => null);
          if (!label?.trim()) continue;

          const tagName = await input.evaluate((el) => el.tagName.toLowerCase());
          const isRequired = (await input.locator(SLDS.requiredAbbr).count()) > 0;

          console.log(`  ✏️  ${label.trim()} [${tagName}]${isRequired ? ' *required' : ''}`);
        }

        await page.locator('button:has-text("Cancel")').first().click().catch(() => {});
      }
    } catch {
      console.log('  Could not enter edit mode.');
    }

    console.log('\n--- RELATED LISTS ---\n');
    const relatedLists = await page.locator('lst-related-list-single-container, force-related-list-single-container').all();
    for (const rl of relatedLists) {
      const title = await rl.locator('h2, span.slds-card__header-title').first().textContent().catch(() => 'Unknown');
      console.log(`  📎 ${title?.trim()}`);
    }

    console.log('\n--- QUICK ACTIONS ---\n');
    const actionsMenu = page.locator('lightning-button-menu[slot="actions"]').first();
    if (await actionsMenu.isVisible({ timeout: 3_000 }).catch(() => false)) {
      await actionsMenu.click();
      const menuItems = await page.locator('lightning-menu-item, runtime_platform_actions-action-renderer').all();
      for (const item of menuItems) {
        const text = await item.textContent().catch(() => null);
        if (text?.trim()) console.log(`  ⚡ ${text.trim()}`);
      }
      await page.keyboard.press('Escape');
    }

    console.log('\n✅ Exploration complete.');
  } finally {
    await browser.close();
  }
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
});
