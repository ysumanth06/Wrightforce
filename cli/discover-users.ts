import * as dotenv from 'dotenv';
import * as fs from 'fs';
import * as path from 'path';
dotenv.config({ path: path.resolve(__dirname, '..', '.env') });

import { getAdminConnection } from '../utils/auth';
import { getQaConfig } from '../utils/qa-config';
import { EXIT_CODE_CONFIG_OR_ALLOWLIST, OrgGuardError, verifyApprovedOrg } from '../utils/org-guard';
import {
  discoverTestUsers,
  enforceSoftCap,
  queryUserRecordAccess,
  selectUsersByAccessPath,
  SoftCapError,
} from '../utils/user-discovery';
import { redactError } from '../utils/redact';

export interface DiscoverUsersArgs {
  records: Record<string, string>;
  requireLabels: string[];
  mode: 'sample' | 'exhaustive';
  confirmCount?: number;
  justification?: string;
  writePersonas: boolean;
  json: boolean;
}

export function parseDiscoverUsersArgs(argv: readonly string[]): DiscoverUsersArgs {
  const out: DiscoverUsersArgs = {
    records: {},
    requireLabels: [],
    mode: 'sample',
    writePersonas: false,
    json: false,
  };

  for (let i = 0; i < argv.length; i++) {
    switch (argv[i]) {
      case '--record': {
        const pair = argv[++i] || '';
        const eq = pair.indexOf('=');
        if (eq > 0) {
          out.records[pair.slice(0, eq).trim()] = pair.slice(eq + 1).trim();
        }
        break;
      }
      case '--require-label': {
        const lbl = (argv[++i] || '').trim();
        if (lbl) out.requireLabels.push(lbl);
        break;
      }
      case '--mode': {
        const m = argv[++i];
        if (m === 'sample' || m === 'exhaustive') out.mode = m;
        break;
      }
      case '--confirm-count': {
        const n = Number.parseInt(argv[++i] || '', 10);
        if (Number.isFinite(n)) out.confirmCount = n;
        break;
      }
      case '--justification':
        out.justification = argv[++i];
        break;
      case '--write-personas':
        out.writePersonas = true;
        break;
      case '--json':
        out.json = true;
        break;
    }
  }

  return out;
}

async function main(): Promise<void> {
  const args = parseDiscoverUsersArgs(process.argv.slice(2));
  if (args.json) {
    process.env.QA_JSON_MODE = '1';
  }
  const cfg = getQaConfig();
  const conn = await getAdminConnection();
  const verified = await verifyApprovedOrg(conn, 'startup');

  const discovery = await discoverTestUsers(conn, {
    alias: process.env.E2E_ADMIN_ALIAS || 'admin',
    orgId15: verified.orgId15,
  });

  const access =
    Object.keys(args.records).length > 0
      ? await queryUserRecordAccess(conn, discovery.users, args.records)
      : undefined;

  const selection = selectUsersByAccessPath(discovery.users, {
    access,
    requireLabels: args.requireLabels,
    genericPermissionSets: cfg.genericPermissionSets,
    mode: args.mode,
  });

  enforceSoftCap(selection.selected.length, {
    confirmCount: args.confirmCount,
    justification: args.justification,
  });

  if (args.writePersonas) {
    const personasPath = path.resolve(__dirname, '..', 'personas.json');
    const personas = selection.selected.map((s) => ({
      name: s.user.name,
      username: '',
      alias: process.env.E2E_ADMIN_ALIAS || 'qa-admin',
      userId: s.user.id,
      expected: {
        profile: s.user.profile,
        role: s.user.role,
        permissionSets: s.user.permissionSets,
      },
    }));
    fs.writeFileSync(personasPath, JSON.stringify({ personas }, null, 2), 'utf8');
  }

  if (args.json) {
    console.log(
      JSON.stringify(
        {
          orgHost: verified.instanceHost,
          discoveredCount: discovery.users.length,
          eligibleCount: selection.eligibleCount,
          selectedCount: selection.selected.length,
          mode: selection.mode,
          softCap: selection.softCap,
          selected: selection.selected.map((s) => ({
            id: s.user.id,
            name: s.user.name,
            profile: s.user.profile,
            pathKey: s.pathKey,
            readableLabels: s.readableLabels,
          })),
        },
        null,
        2,
      ),
    );
    return;
  }

  console.log(`\nDiscovered ${discovery.users.length} active Test user(s); selected ${selection.selected.length} (${selection.mode}):\n`);
  for (const s of selection.selected) {
    console.log(`  • ${s.user.name} (${s.user.id}) — Path: ${s.pathKey}`);
  }
  if (args.writePersonas) {
    console.log('\n✅ Wrote selected Test users to personas.json (use with --auth-mode login-as).');
  }
}

if (require.main === module) {
  main().catch((err) => {
    if (err instanceof OrgGuardError || err instanceof SoftCapError) {
      console.error(`❌ ${err.message}`);
      process.exit(err.exitCode);
    }
    console.error(`Discover users failed: ${redactError(err)}`);
    process.exit(EXIT_CODE_CONFIG_OR_ALLOWLIST);
  });
}
