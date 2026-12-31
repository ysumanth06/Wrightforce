import * as dotenv from 'dotenv';
import * as path from 'path';
dotenv.config({ path: path.resolve(__dirname, '..', '.env') });

import { authenticateNewContext } from '../utils/auth';
import { launchGoogleChromeOnly } from '../utils/launch-chrome';
import { buildSalesforceUrl, waitForPageReady, waitForSpinner } from '../utils/sf-helpers';
import { FLOW, LIGHTNING, SLDS } from '../utils/selectors';

interface ExploreFlowOptions {
  flow: string;
  profile: string;
}

function parseArgs(): ExploreFlowOptions {
  const args = process.argv.slice(2);
  const options: ExploreFlowOptions = {
    flow: '',
    profile: 'System Administrator',
  };

  for (let i = 0; i < args.length; i++) {
    switch (args[i]) {
      case '--flow':
        options.flow = args[++i] || '';
        break;
      case '--profile':
        options.profile = args[++i] || 'System Administrator';
        break;
    }
  }

  if (!options.flow) {
    console.error('Usage: npm run explore:flow -- --flow <FlowApiName> [--profile "Profile Name"]');
    process.exit(1);
  }

  return options;
}

async function main(): Promise<void> {
  const options = parseArgs();

  console.log('╔══════════════════════════════════════════════════╗');
  console.log('║   SF QA Automation - Flow Explorer               ║');
  console.log('╚══════════════════════════════════════════════════╝');
  console.log(`Flow: ${options.flow}`);
  console.log(`Profile: ${options.profile}`);

  const browser = await launchGoogleChromeOnly({ headless: true });

  try {
    const { page, conn } = await authenticateNewContext(browser, options.profile);

    console.log(`\nOpening flow: /flow/${options.flow}`);
    await page.goto(buildSalesforceUrl(conn.instanceUrl, `/flow/${options.flow}`), {
      waitUntil: 'domcontentloaded',
    });
    await waitForPageReady(page);

    let screenNumber = 0;
    let hasMoreScreens = true;

    while (hasMoreScreens) {
      screenNumber++;
      console.log(`\n--- SCREEN ${screenNumber} ---\n`);

      const header = await page.locator(`${FLOW.header}, flowruntime-screen-field h2, h2`).first().textContent().catch(() => '');
      if (header?.trim()) {
        console.log(`  Title: ${header.trim()}`);
      }

      const fields = await page.locator(
        `${FLOW.screen} ${LIGHTNING.input}, ${FLOW.screen} ${LIGHTNING.combobox}, ` +
        `${FLOW.screen} ${LIGHTNING.textarea}, ${FLOW.screen} ${LIGHTNING.datepicker}, ` +
        `${FLOW.screen} ${LIGHTNING.radioGroup}, ${FLOW.screen} ${LIGHTNING.checkboxGroup}, ` +
        `${FLOW.screen} ${LIGHTNING.lookup}`
      ).all();

      for (const field of fields) {
        const label = await field.locator('label, .slds-form-element__label').first().textContent().catch(() => null);
        if (!label?.trim()) continue;

        const tagName = await field.evaluate((el) => el.tagName.toLowerCase());
        const isRequired = (await field.locator(SLDS.requiredAbbr).count()) > 0;

        let fieldType = tagName.replace('lightning-', '');
        if (tagName.includes('combobox')) fieldType = 'picklist';
        if (tagName.includes('radio')) fieldType = 'radio';
        if (tagName.includes('checkbox')) fieldType = 'checkbox';
        if (tagName.includes('datepicker')) fieldType = 'date';
        if (tagName.includes('textarea')) fieldType = 'textarea';
        if (tagName.includes('lookup')) fieldType = 'lookup';

        console.log(`  📋 ${label.trim()} [${fieldType}]${isRequired ? ' *required' : ''}`);

        if (tagName.includes('combobox')) {
          try {
            await field.click();
            const opts = await page.locator('lightning-base-combobox-item').all();
            const values: string[] = [];
            for (const opt of opts.slice(0, 10)) {
              const text = await opt.textContent().catch(() => '');
              if (text?.trim()) values.push(text.trim());
            }
            if (values.length > 0) {
              console.log(`         Options: ${values.join(', ')}`);
            }
            await page.keyboard.press('Escape');
          } catch {
            // skip
          }
        }
      }

      const displayTexts = await page.locator(`${FLOW.screen} flowruntime-display-text-lwc, ${FLOW.screen} [data-component-id*="DisplayText"]`).all();
      for (const dt of displayTexts) {
        const text = await dt.textContent().catch(() => '');
        if (text?.trim()) {
          console.log(`  📝 Display Text: ${text.trim().substring(0, 100)}...`);
        }
      }

      const buttons = await page.locator(`${FLOW.navigation} button`).all();
      const buttonNames: string[] = [];
      for (const btn of buttons) {
        const name = await btn.textContent().catch(() => '');
        if (name?.trim()) buttonNames.push(name.trim());
      }
      console.log(`  🔘 Buttons: ${buttonNames.join(', ')}`);

      const hasNext = buttonNames.some((b) => b.toLowerCase().includes('next'));
      if (hasNext) {
        try {
          const nextBtn = page.locator(`${FLOW.navigation} button`).filter({ hasText: 'Next' }).first();
          await nextBtn.click();
          await waitForSpinner(page);
          await waitForPageReady(page);
        } catch {
          hasMoreScreens = false;
        }
      } else {
        hasMoreScreens = false;
      }
    }

    console.log(`\n✅ Flow exploration complete. ${screenNumber} screen(s) found.`);
  } finally {
    await browser.close();
  }
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
});
