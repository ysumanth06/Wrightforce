import * as crypto from 'crypto';
import * as dotenv from 'dotenv';
import * as fs from 'fs';
import * as path from 'path';
import { execFileSync } from 'child_process';
import { browserDisplayName, launchGoogleChromeOnly, resolveBrowserChannel } from '../utils/launch-chrome';
import { getQaConfig, getQaConfigSummary, QA_CONFIG_EXAMPLE_PATH, QA_CONFIG_PATH } from '../utils/qa-config';
import {
  getDefaultAllowlistPath,
  loadAllowlist,
  looksLikeProduction,
  normalizeHost,
  normalizeOrgId,
} from '../utils/org-guard';

dotenv.config({ path: path.resolve(__dirname, '..', '.env') });

const ROOT_DIR = path.resolve(__dirname, '..');

/**
 * Generate 2048-bit RSA keypair (openssl with Node crypto fallback) and a deployment-ready
 * Salesforce Connected App XML metadata file for optional JWT CI/CD auth.
 */
export function generateJwtCertAndConnectedAppXml(certsDir: string): {
  keyPath: string;
  certPath: string;
  connectedAppXmlPath: string;
} {
  fs.mkdirSync(certsDir, { recursive: true });
  const keyPath = path.join(certsDir, 'server.key');
  const certPath = path.join(certsDir, 'server.crt');
  const connectedAppXmlPath = path.join(certsDir, 'SF_QA_Automation.connectedApp-meta.xml');

  if (!fs.existsSync(keyPath) || !fs.existsSync(certPath)) {
    try {
      execFileSync(
        'openssl',
        [
          'req',
          '-x509',
          '-sha256',
          '-nodes',
          '-days',
          '365',
          '-newkey',
          'rsa:2048',
          '-keyout',
          keyPath,
          '-out',
          certPath,
          '-subj',
          '/CN=sf-qa-automation',
        ],
        { stdio: 'pipe' },
      );
    } catch {
      const { privateKey, publicKey } = crypto.generateKeyPairSync('rsa', {
        modulusLength: 2048,
        publicKeyEncoding: { type: 'spki', format: 'pem' },
        privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
      });
      fs.writeFileSync(keyPath, privateKey, { mode: 0o600 });
      fs.writeFileSync(certPath, publicKey, 'utf8');
    }
  }

  const certPem = fs.readFileSync(certPath, 'utf8');
  const cleanB64 = certPem
    .replace(/-----BEGIN [A-Z0-9 ]+-----/g, '')
    .replace(/-----END [A-Z0-9 ]+-----/g, '')
    .replace(/\s+/g, '');

  const xml = `<?xml version="1.0" encoding="UTF-8"?>
<ConnectedApp xmlns="http://soap.sforce.com/2006/04/metadata">
    <label>SF QA Automation</label>
    <contactEmail>qa-automation@example.invalid</contactEmail>
    <oauthConfig>
        <callbackUrl>http://localhost:1717/OauthRedirect</callbackUrl>
        <certificate>${cleanB64}</certificate>
        <scopes>Api</scopes>
        <scopes>Web</scopes>
        <scopes>RefreshToken</scopes>
    </oauthConfig>
    <oauthPolicy>
        <permittedUsers>AdminApprovedPreAuthorized</permittedUsers>
        <ipRelaxation>Bypass</ipRelaxation>
    </oauthPolicy>
</ConnectedApp>
`;
  fs.writeFileSync(connectedAppXmlPath, xml, 'utf8');
  return { keyPath, certPath, connectedAppXmlPath };
}

/**
 * Enroll an approved QA sandbox Org ID and My Domain host into the user-home allowlist (outside git).
 * Refuses Production-looking hosts (HC-1).
 */
export function enrollAllowlistEntry(
  orgId: string,
  instanceUrlOrHost: string,
  allowlistPath: string = getDefaultAllowlistPath(),
): { path: string; orgId15: string; host: string } {
  const orgId15 = normalizeOrgId(orgId);
  const host = normalizeHost(instanceUrlOrHost);
  if (!host || looksLikeProduction(host, undefined)) {
    throw new Error(
      `Refused to enroll Production-looking host "${instanceUrlOrHost}" into QA allowlist.`,
    );
  }

  const existing = loadAllowlist(allowlistPath);
  const merged = {
    approvedOrgIds: [...new Set([...existing.approvedOrgIds, orgId15])],
    approvedInstanceHosts: [...new Set([...existing.approvedInstanceHosts, host])],
    allowSharedSandbox: existing.allowSharedSandbox ?? false,
  };

  fs.mkdirSync(path.dirname(allowlistPath), { recursive: true });
  fs.writeFileSync(allowlistPath, JSON.stringify(merged, null, 2), 'utf8');
  return { path: allowlistPath, orgId15, host };
}

function ensureDirectory(dirPath: string): boolean {
  if (fs.existsSync(dirPath)) return false;
  fs.mkdirSync(dirPath, { recursive: true });
  return true;
}

function copyExampleIfMissing(source: string, target: string): boolean {
  if (fs.existsSync(target) || !fs.existsSync(source)) return false;
  fs.copyFileSync(source, target);
  return true;
}

function checkNodeVersion(): boolean {
  const majorVersion = Number.parseInt(process.version.slice(1).split('.')[0], 10);
  if (majorVersion >= 18) {
    console.log(`✅ Node.js ${process.version} (requires v18+)`);
    return true;
  }

  console.log(`❌ Node.js ${process.version} -- requires v18 or higher`);
  return false;
}

async function checkChrome(): Promise<boolean> {
  const channel = resolveBrowserChannel();
  const displayName = browserDisplayName(channel);
  try {
    const browser = await launchGoogleChromeOnly({ headless: true, channel });
    await browser.close();
    console.log(`✅ ${displayName} available (Playwright channel: ${channel})`);
    return true;
  } catch (err) {
    console.log(`❌ ${displayName} could not be launched.`);
    console.log(`   ${err instanceof Error ? err.message : String(err)}`);
    return false;
  }
}

async function main(): Promise<void> {
  console.log('╔══════════════════════════════════════════════════╗');
  console.log('║   SF QA Automation - Bootstrap                  ║');
  console.log('╚══════════════════════════════════════════════════╝\n');

  let ok = true;
  const created: string[] = [];

  ok = checkNodeVersion() && ok;

  for (const dir of ['config', 'reports', 'screenshots', 'test-results', 'metadata-cache']) {
    if (ensureDirectory(path.join(ROOT_DIR, dir))) {
      created.push(`${dir}/`);
    }
  }

  const envCreated = copyExampleIfMissing(path.join(ROOT_DIR, '.env.example'), path.join(ROOT_DIR, '.env'));
  if (envCreated) created.push('.env');

  const personasCreated = copyExampleIfMissing(
    path.join(ROOT_DIR, 'personas.example.json'),
    path.join(ROOT_DIR, 'personas.json'),
  );
  if (personasCreated) created.push('personas.json');

  const configCreated = copyExampleIfMissing(QA_CONFIG_EXAMPLE_PATH, QA_CONFIG_PATH);
  if (configCreated) created.push(path.relative(ROOT_DIR, QA_CONFIG_PATH));

  const nodeModulesPath = path.join(ROOT_DIR, 'node_modules');
  if (!fs.existsSync(nodeModulesPath)) {
    console.log('⚠️  node_modules/ is missing. Run `npm install` before the first test run.');
    ok = false;
  } else {
    console.log('✅ node_modules/ found');
  }

  ok = (await checkChrome()) && ok;

  const config = getQaConfig();
  console.log(`✅ QA config loaded: ${getQaConfigSummary()}`);
  console.log(`✅ Default objects: ${config.defaultObjects.join(', ')}`);

  const envPath = path.join(ROOT_DIR, '.env');
  if (fs.existsSync(envPath)) {
    console.log('✅ .env file ready');
  } else {
    console.log('❌ .env file missing');
    ok = false;
  }

  const personasPath = path.join(ROOT_DIR, 'personas.json');
  if (fs.existsSync(personasPath)) {
    console.log('✅ personas.json ready');
  } else {
    console.log('⚠️  personas.json missing');
  }

  const argv = process.argv.slice(2);
  const jwtWizard = argv.includes('--jwt-wizard');
  const orgIdIdx = argv.indexOf('--org-id');
  const hostIdx = argv.indexOf('--host');

  if (jwtWizard) {
    const res = generateJwtCertAndConnectedAppXml(path.join(ROOT_DIR, 'certs'));
    created.push(path.relative(ROOT_DIR, res.keyPath));
    created.push(path.relative(ROOT_DIR, res.certPath));
    created.push(path.relative(ROOT_DIR, res.connectedAppXmlPath));
    console.log(`✅ Generated RSA JWT certs + Connected App metadata in certs/`);
  }

  if (orgIdIdx !== -1 && hostIdx !== -1 && argv[orgIdIdx + 1] && argv[hostIdx + 1]) {
    const enrolled = enrollAllowlistEntry(argv[orgIdIdx + 1], argv[hostIdx + 1]);
    console.log(`✅ Enrolled approved sandbox (${enrolled.host}) in ${enrolled.path}`);
  } else {
    const allowlist = loadAllowlist();
    if (allowlist.approvedOrgIds.length === 0 && allowlist.approvedInstanceHosts.length === 0) {
      console.log(
        `⚠️  Org allowlist not enrolled yet (${getDefaultAllowlistPath()}). ` +
          `Read Org ID from plain \`sf org display\` (never \`--json\` in shared terminals) and run:\n` +
          `   npm run qa:bootstrap -- --org-id <15/18-char-Id> --host <sandbox.my.salesforce.com>`,
      );
    } else {
      console.log(`✅ Org allowlist ready (${allowlist.source})`);
    }
  }

  if (created.length > 0) {
    console.log('\nCreated or initialized:');
    for (const item of created) {
      console.log(`  - ${item}`);
    }
  }

  console.log('\nNext step: npm run qa:verify && npm run qa:doctor');

  if (!ok) {
    process.exitCode = 1;
  }
}

if (require.main === module) {
  main().catch((err) => {
    console.error('Bootstrap failed:', err);
    process.exit(1);
  });
}
