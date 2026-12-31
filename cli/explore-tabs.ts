import * as dotenv from 'dotenv';
import * as path from 'path';
dotenv.config({ path: path.resolve(__dirname, '..', '.env') });

import { authenticateNewContext } from '../utils/auth';
import { launchGoogleChromeOnly } from '../utils/launch-chrome';
import { waitForPageReady } from '../utils/sf-helpers';

interface ExploreTabsOptions {
  profile: string;
}

function parseArgs(): ExploreTabsOptions {
  const args = process.argv.slice(2);
  const options: ExploreTabsOptions = {
    profile: 'System Administrator',
  };

  for (let i = 0; i < args.length; i++) {
    if (args[i] === '--profile') {
      options.profile = args[++i] || 'System Administrator';
    }
  }

  return options;
}

async function main(): Promise<void> {
  const options = parseArgs();

  console.log('╔══════════════════════════════════════════════════╗');
  console.log('║   SF QA Automation - Tab Explorer                ║');
  console.log('╚══════════════════════════════════════════════════╝');
  console.log(`Profile: ${options.profile}`);

  const browser = await launchGoogleChromeOnly({ headless: true });

  try {
    const { page } = await authenticateNewContext(browser, options.profile);

    console.log('\n--- NAVIGATION BAR TABS ---\n');

    await page.waitForSelector('one-app-nav-bar-item-root', { timeout: 15_000 });
    const navItems = await page.locator('one-app-nav-bar-item-root').all();

    for (const item of navItems) {
      const link = item.locator('a').first();
      const title = await link.getAttribute('title').catch(() => null);
      const text = await link.textContent().catch(() => '');
      console.log(`  📌 ${title || text?.trim() || 'Unknown Tab'}`);
    }

    console.log(`\n  Total nav bar tabs: ${navItems.length}`);

    console.log('\n--- APP LAUNCHER ITEMS ---\n');

    try {
      const appLauncher = page.locator('button[title="App Launcher"]').first();
      await appLauncher.click();
      await page.waitForSelector('one-app-launcher-modal', { timeout: 10_000 });

      const viewAll = page.getByText('View All', { exact: false }).first();
      if (await viewAll.isVisible({ timeout: 3_000 }).catch(() => false)) {
        await viewAll.click();
        await waitForPageReady(page);
      }

      const appTileLocator = page.locator('one-app-launcher-app-tile, lightning-formatted-rich-text');
      await appTileLocator.first().waitFor({ state: 'visible', timeout: 10_000 }).catch(() => {});

      const appItems = await appTileLocator.all();
      let appCount = 0;
      for (const item of appItems.slice(0, 30)) {
        const text = await item.textContent().catch(() => '');
        if (text?.trim()) {
          console.log(`  🔷 ${text.trim().substring(0, 60)}`);
          appCount++;
        }
      }

      console.log(`\n  Total app launcher items found: ${appCount}`);
      await page.keyboard.press('Escape');
    } catch {
      console.log('  Could not open App Launcher.');
    }

    console.log('\n✅ Tab exploration complete.');
  } finally {
    await browser.close();
  }
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
});
