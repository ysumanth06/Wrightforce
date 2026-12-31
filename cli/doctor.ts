import * as dotenv from 'dotenv';
import * as path from 'path';
import * as fs from 'fs';
import {
  getQaConfigSummary,
  getQaDefaultObjects,
  getQaAutoCleanupDays,
  getQaEvidenceLevel,
  getQaWorkers,
  isQaHeaded,
  shouldPersistTestData,
  shouldUseMcpForAuthoringOnly,
} from '../utils/qa-config';
import { getDefaultAllowlistPath, loadAllowlist, verifyApprovedOrg } from '../utils/org-guard';
import { redactError } from '../utils/redact';
dotenv.config({ path: path.resolve(__dirname, '..', '.env') });

async function main(): Promise<void> {
  console.log('╔══════════════════════════════════════════════════╗');
  console.log('║   SF QA Automation - Doctor (Health Check)       ║');
  console.log('╚══════════════════════════════════════════════════╝\n');

  let allPassed = true;

  const nodeVersion = process.version;
  const majorVersion = parseInt(nodeVersion.slice(1).split('.')[0], 10);
  if (majorVersion >= 18) {
    console.log(`✅ Node.js ${nodeVersion} (requires v18+)`);
  } else {
    console.log(`❌ Node.js ${nodeVersion} -- requires v18 or higher`);
    allPassed = false;
  }

  try {
    require('@playwright/test');
    console.log('✅ Playwright installed');
  } catch {
    console.log('❌ Playwright not installed. Run: npm install');
    allPassed = false;
  }

  try {
    const { browserDisplayName, launchGoogleChromeOnly, resolveBrowserChannel } = await import('../utils/launch-chrome');
    const channel = resolveBrowserChannel();
    const displayName = browserDisplayName(channel);
    const browser = await launchGoogleChromeOnly({ headless: true, channel });
    await browser.close();
    console.log(`✅ ${displayName} available (Playwright channel: ${channel})`);
  } catch (e) {
    console.log('❌ Enterprise browser could not be launched.');
    console.log(`   ${e instanceof Error ? e.message : String(e)}`);
    allPassed = false;
  }

  const envPath = path.resolve(__dirname, '..', '.env');
  if (fs.existsSync(envPath)) {
    console.log('✅ .env file found');
  } else {
    console.log('❌ .env file missing');
    allPassed = false;
  }

  const configPath = path.resolve(__dirname, '..', 'config', 'qa.config.json');
  if (fs.existsSync(configPath)) {
    console.log('✅ config/qa.config.json found');
  } else {
    console.log('⚠️  config/qa.config.json missing (using example/defaults)');
  }

  const adminAlias = process.env.E2E_ADMIN_ALIAS;
  if (adminAlias) {
    console.log(`✅ E2E_ADMIN_ALIAS: ${adminAlias}`);
  } else {
    console.log('⚠️  E2E_ADMIN_ALIAS not set (JWT fallback only)');
  }

  const jwtVars = ['E2E_JWT_CLIENT_ID', 'E2E_JWT_KEY_FILE', 'E2E_JWT_INSTANCE_URL'];
  for (const v of jwtVars) {
    if (process.env[v]) {
      console.log(`✅ ${v} configured`);
    } else if (adminAlias) {
      console.log(`⚠️  ${v} not set (optional when using sf CLI auth)`);
    } else {
      console.log(`❌ ${v} not set`);
      allPassed = false;
    }
  }
  if (process.env.QA_PREFIX) console.log('✅ QA_PREFIX configured');
  else {
    console.log('❌ QA_PREFIX not set');
    allPassed = false;
  }

  const personasPath = path.resolve(__dirname, '..', 'personas.json');
  const hasPersonasFile = fs.existsSync(personasPath);
  if (hasPersonasFile) {
    console.log('✅ personas.json found');
  } else if (process.env.E2E_JWT_USERS) {
    console.log('✅ E2E_JWT_USERS configured (no personas.json)');
  } else {
    console.log('❌ No personas.json and no E2E_JWT_USERS');
    allPassed = false;
  }

  console.log('\n--- Shared QA config ---\n');
  console.log(`Mode: ${isQaHeaded() ? 'headed' : 'headless'}`);
  console.log(`Evidence: ${getQaEvidenceLevel()}`);
  console.log(`Workers: ${getQaWorkers()}`);
  console.log(`Default objects: ${getQaDefaultObjects().join(', ')}`);
  console.log(`Auto cleanup days: ${getQaAutoCleanupDays()}`);
  console.log(`Persist test data: ${shouldPersistTestData() ? 'yes' : 'no'}`);
  console.log(`MCP authoring only: ${shouldUseMcpForAuthoringOnly() ? 'yes' : 'no'}`);
  console.log(`Config summary: ${getQaConfigSummary()}`);

  const allowlist = loadAllowlist();
  if (allowlist.approvedOrgIds.length > 0 || allowlist.approvedInstanceHosts.length > 0) {
    console.log(
      `✅ Org allowlist loaded (${allowlist.approvedOrgIds.length} ID(s), ${allowlist.approvedInstanceHosts.length} host(s)) from ${allowlist.source}`,
    );
  } else {
    console.log(
      `❌ Org allowlist missing/empty (${getDefaultAllowlistPath()}). Run \`npm run qa:bootstrap\` or set SF_QA_ALLOWLIST_JSON.`,
    );
    allPassed = false;
  }

  const keyFile = path.resolve(__dirname, '..', process.env.E2E_JWT_KEY_FILE || 'certs/server.key');
  if (process.env.E2E_JWT_KEY_STRING?.trim() || process.env.SF_JWT_KEY?.trim()) {
    console.log('✅ Private key: zero-file env var (E2E_JWT_KEY_STRING / SF_JWT_KEY)');
  } else if (fs.existsSync(keyFile)) {
    console.log(`✅ Private key: ${keyFile}`);
  } else {
    console.log(`⚠️  Private key not found at ${keyFile} (OK when using sf CLI auth only)`);
  }

  console.log('\n--- Connections & personas ---\n');

  try {
    const { getAdminConnection, getConnection, loadPersonas } = await import('../utils/auth');
    const { isSupportedEnglishLocale, queryPersonaSetup } = await import('../utils/metadata-scanner');
    const { scanPackageRegistry, enrichRegistryWithLicenseNamespaces } = await import(
      '../utils/package-scanner',
    );
    const { collectExpandedPermissionSetIds } = await import('../utils/permission-sets');
    const { getLicensedNamespacesForUser } = await import('../utils/package-license-gating');

    const conn = await getAdminConnection();
    const verified = await verifyApprovedOrg(conn, 'verify');
    console.log(`✅ Approved org: ${verified.instanceHost} (IsSandbox=${verified.isSandbox}, Type=${verified.organizationType || 'Unknown'})`);
    console.log('   ℹ️  Security hygiene: never run `sf org display --json` in a shared terminal.');

    const personas = loadPersonas();
    for (const p of personas) {
      try {
        const pConn = await getConnection(p);
        await verifyApprovedOrg(pConn, 'verify', { expectedOrgId15: verified.orgId15 });
        console.log(`✅ Auth: ${p.name}`);
      } catch (e) {
        console.log(`❌ Auth failed for ${p.name}: ${redactError(e)}`);
        allPassed = false;
      }
      const setup = await queryPersonaSetup(conn, p.username);
      if (setup) {
        if (setup.languageLocaleKey && !isSupportedEnglishLocale(setup.languageLocaleKey)) {
          console.log(
            `❌ Persona "${p.name}": LanguageLocaleKey="${setup.languageLocaleKey}" is not supported (English en_* user language required).`,
          );
          allPassed = false;
        }
        try {
          const expanded = await collectExpandedPermissionSetIds(conn, setup.userId);
          console.log(`   PS+PSG expanded PermissionSet ids: ${expanded.length}`);
        } catch {
          /* ignore */
        }
        const psOk =
          p.expected.permissionSets?.length === 0 ||
          p.expected.permissionSets?.every((x) => setup.permissionSetNames.includes(x));
        if (!psOk) {
          console.log(
            `⚠️  Persona "${p.name}": expected PS [${p.expected.permissionSets?.join(', ')}] vs org [${setup.permissionSetNames.join(', ')}]`,
          );
        }
        if (setup.profileName !== p.expected.profile) {
          console.log(
            `⚠️  Persona "${p.name}": expected profile "${p.expected.profile}", org has "${setup.profileName}"`,
          );
        }
      } else {
        console.log(`⚠️  Could not load User row for ${p.username}`);
      }
    }

    console.log('\n--- Installed packages (informational) ---\n');
    try {
      const reg = await scanPackageRegistry(conn);
      await enrichRegistryWithLicenseNamespaces(conn, reg);
      console.log(`Packages: ${reg.packages.length} | Namespaces: ${reg.namespaces.join(', ') || 'none'}`);
      for (const [id, cap] of reg.licenseCapacity) {
        console.log(`   License ${id}: ${cap.used}/${cap.total} used`);
      }
      for (const p of loadPersonas()) {
        const ns = await getLicensedNamespacesForUser(conn, p.username, reg);
        console.log(
          `   UserPackageLicense namespaces for "${p.name}": ${[...ns].join(', ') || '(none mapped)'}`,
        );
      }
    } catch (e) {
      console.log(`⚠️  Package scan: ${e}`);
    }

    const communityUrl = process.env.COMMUNITY_URL;
    if (communityUrl) {
      console.log('\n--- Experience Cloud URL ---\n');
      try {
        const r = await fetch(communityUrl, { method: 'HEAD', redirect: 'follow' });
        console.log(`COMMUNITY_URL HEAD status: ${r.status}`);
      } catch (e) {
        console.log(`⚠️  COMMUNITY_URL check: ${e}`);
      }
    }

    console.log('\n--- Session Health ---\n');
    try {
      await conn.identity();
      console.log('✅ Active API session verified in memory (no tokens logged)');
    } catch (e) {
      console.log(`⚠️  Session check: ${redactError(e)}`);
    }
  } catch (err) {
    console.log(`❌ Connection / org-guard / persona checks failed: ${redactError(err)}`);
    allPassed = false;
  }

  console.log('\n--- Directories ---\n');
  for (const dir of ['utils', 'cli', 'generators', 'fixtures', 'page-objects', 'tests/generated']) {
    const p = path.resolve(__dirname, '..', dir);
    console.log(fs.existsSync(p) ? `✅ ${dir}/` : `⚠️  ${dir}/`);
  }

  console.log('\n' + '═'.repeat(50));
  if (allPassed) {
    console.log('✅ Doctor completed (review warnings above).');
    console.log('  npm run qa:generate | npm run qa:run | npm start');
  } else {
    console.log('❌ Fix failures above and re-run: npm run qa:doctor');
    process.exitCode = 1;
  }
}

main().catch((err) => {
  console.error('Doctor failed:', err);
  process.exit(1);
});
