/**
 * Runs once before all tests.
 * 1. Resets per-run registries.
 * 2. Enforces fail-closed Org Allowlist & Production Block (HC-1) unless running Target A local LWC preview.
 * 3. Ensures Google Chrome is installed so failures are explicit.
 */
import { browserDisplayName, launchGoogleChromeOnly, resolveBrowserChannel } from './utils/launch-chrome';
import { resetRunSeededRegistry } from './utils/seeded-registry';
import { resetDynamicFormsFindings } from './utils/dynamic-forms-detector';
import { getAdminConnection } from './utils/auth';
import { isLoopbackUrl, OrgGuardError, verifyApprovedOrg } from './utils/org-guard';
import { redactError } from './utils/redact';

export default async function globalSetup(): Promise<void> {
  // Always start each Playwright run with a clean shared-seed registry and pilot detector log
  resetRunSeededRegistry();
  resetDynamicFormsFindings();

  const localE2eUrl = process.env.E2E_LOCAL_URL?.trim();
  if (localE2eUrl) {
    if (!isLoopbackUrl(localE2eUrl)) {
      throw new Error(
        `[sf-qa-automation] E2E_LOCAL_URL must be a localhost/loopback URL (received: ${localE2eUrl}).`,
      );
    }
    console.log(`[sf-qa-automation] Target A local LWC preview mode (${localE2eUrl}) — skipping org guard.`);
  } else {
    try {
      const adminConn = await getAdminConnection();
      const verified = await verifyApprovedOrg(adminConn, 'startup');
      process.env.QA_VERIFIED_ORG_ID15 = verified.orgId15;
      const orgLabel = verified.organizationType || (verified.isSandbox ? 'Sandbox' : 'Dev Org');
      console.log(
        `[sf-qa-automation] ✅ Org guard verified approved org (${verified.instanceHost}, ${orgLabel})`,
      );
    } catch (err) {
      if (err instanceof OrgGuardError) {
        console.error(`\n❌ ${err.message}\n`);
        process.exit(err.exitCode);
      }
      console.error(`\n❌ [org-guard:startup] ${redactError(err)}\n`);
      throw err;
    }
  }

  if (process.env.SKIP_CHROME_CHECK === '1' || process.env.SKIP_CHROME_CHECK === 'true') {
    console.warn('[sf-qa-automation] SKIP_CHROME_CHECK is set — skipping Chrome verification.');
    return;
  }

  let browser;
  const channel = resolveBrowserChannel();
  const displayName = browserDisplayName(channel);
  try {
    browser = await launchGoogleChromeOnly({ headless: true, channel });
  } catch (e) {
    const msg = redactError(e);
    console.error('\n');
    console.error('╔══════════════════════════════════════════════════════════════════╗');
    console.error(`║  ${displayName} is required to run these tests`.padEnd(67) + '║');
    console.error('╚══════════════════════════════════════════════════════════════════╝');
    console.error('');
    console.error(msg);
    console.error('');
    console.error(
      `Install ${displayName} from your enterprise software catalog (or set PLAYWRIGHT_BROWSER_CHANNEL=msedge|chrome), then run the command again.`,
    );
    console.error('');
    throw e;
  }

  await browser.close();
}
