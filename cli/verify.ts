import * as dotenv from 'dotenv';
import * as path from 'path';
dotenv.config({ path: path.resolve(__dirname, '..', '.env') });

import { getAdminConnection, getConnection, getPersona } from '../utils/auth';
import {
  EXIT_CODE_CONFIG_OR_ALLOWLIST,
  EXIT_CODE_OK,
  EXIT_CODE_PRODUCTION_BLOCKED,
  EXIT_CODE_TEST_FAIL,
  getDefaultAllowlistPath,
  loadAllowlist,
  looksLikeProduction,
  matchAllowlist,
  normalizeHost,
  OrgGuardError,
} from '../utils/org-guard';
import { redactError } from '../utils/redact';

export interface VerifyArgs {
  targetOrg?: string;
  persona?: string;
  json: boolean;
}

export function parseVerifyArgs(argv: readonly string[]): VerifyArgs {
  const out: VerifyArgs = { json: false };
  for (let i = 0; i < argv.length; i++) {
    switch (argv[i]) {
      case '--target-org':
      case '-o':
        out.targetOrg = argv[++i];
        break;
      case '--persona':
        out.persona = argv[++i];
        break;
      case '--json':
        out.json = true;
        break;
    }
  }
  return out;
}

async function main(): Promise<void> {
  const args = parseVerifyArgs(process.argv.slice(2));
  if (args.json) {
    process.env.QA_JSON_MODE = '1';
  }
  const alias = args.targetOrg || process.env.E2E_ADMIN_ALIAS || '';

  let conn;
  try {
    if (args.persona) {
      conn = await getConnection(getPersona(args.persona));
    } else if (args.targetOrg) {
      conn = await getConnection({
        name: args.targetOrg,
        username: '',
        alias: args.targetOrg,
        expected: { profile: '', role: '', permissionSets: [] },
      });
    } else {
      conn = await getAdminConnection();
    }
  } catch (err) {
    const payload = {
      connected: false,
      alias: alias || '(default)',
      error: redactError(err),
      exitCode: EXIT_CODE_TEST_FAIL,
    };
    if (args.json) console.log(JSON.stringify(payload, null, 2));
    else console.error(`❌ Not connected (${payload.alias}): ${payload.error}`);
    process.exit(EXIT_CODE_TEST_FAIL);
  }

  try {
    const res = await conn.query<{
      Id: string;
      IsSandbox: boolean;
      OrganizationType?: string;
      InstanceName?: string;
    }>('SELECT Id, IsSandbox, OrganizationType, InstanceName FROM Organization LIMIT 1');
    const orgRow = res.records?.[0];
    const orgId15 = (orgRow?.Id || '').slice(0, 15);
    const isSandbox = Boolean(orgRow?.IsSandbox);
    const organizationType = orgRow?.OrganizationType || 'Unknown';
    const instanceHost = normalizeHost(conn.instanceUrl || '');
    const isProd = looksLikeProduction(conn.instanceUrl || '', isSandbox, organizationType);
    const allowlist = loadAllowlist();
    const match = matchAllowlist(orgId15, conn.instanceUrl || '', allowlist);

    let exitCode = EXIT_CODE_OK;
    let status = isSandbox ? 'APPROVED_SANDBOX' : 'APPROVED_DEV_ORG';
    if (isProd) {
      exitCode = EXIT_CODE_PRODUCTION_BLOCKED;
      status = 'PRODUCTION_BLOCKED';
    } else if (match.emptyAllowlist) {
      exitCode = EXIT_CODE_CONFIG_OR_ALLOWLIST;
      status = 'ALLOWLIST_EMPTY';
    } else if (!match.matched) {
      exitCode = EXIT_CODE_CONFIG_OR_ALLOWLIST;
      status = 'NOT_ALLOWLISTED';
    }

    const report = {
      connected: true,
      status,
      alias: alias || '(admin)',
      instanceHost,
      isSandbox,
      organizationType,
      orgIdMatch: match.idMatch,
      hostMatch: match.hostMatch,
      matched: match.matched,
      allowlistSource: allowlist.source || getDefaultAllowlistPath(),
      exitCode,
    };

    if (args.json) {
      console.log(JSON.stringify(report, null, 2));
    } else {
      console.log(`Alias:          ${report.alias}`);
      console.log(`Instance Host:  ${report.instanceHost}`);
      console.log(`Org Type:       ${report.organizationType}`);
      console.log(`IsSandbox:      ${report.isSandbox ? 'YES' : 'NO'}`);
      console.log(`Org ID Match:   ${report.orgIdMatch ? 'YES' : 'NO'}`);
      console.log(`Host Match:     ${report.hostMatch ? 'YES' : 'NO'}`);
      console.log(`Allowlist:      ${report.allowlistSource}`);
      console.log(`Status:         ${report.status}`);
    }

    process.exit(exitCode);
  } catch (err) {
    const exitCode = err instanceof OrgGuardError ? err.exitCode : EXIT_CODE_TEST_FAIL;
    const msg = redactError(err);
    if (args.json) console.log(JSON.stringify({ connected: false, error: msg, exitCode }, null, 2));
    else console.error(`❌ Verify failed: ${msg}`);
    process.exit(exitCode);
  }
}

if (require.main === module) {
  main().catch((err) => {
    console.error(`Verify error: ${redactError(err)}`);
    process.exit(EXIT_CODE_TEST_FAIL);
  });
}
