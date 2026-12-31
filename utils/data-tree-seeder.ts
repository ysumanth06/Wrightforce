/**
 * Safe Relational Data Tree Seeder (HC-1, HC-7).
 * Uses `execFileSync('sf', ['data', 'import', 'tree', ...])` (zero shell interpolation),
 * strictly gated by `areQaMutationsAllowed()` and `verifyApprovedOrg()`.
 */

import { execFileSync } from 'child_process';
import * as fs from 'fs';
import * as path from 'path';
import type { Connection } from 'jsforce';
import { verifyApprovedOrg } from './org-guard';
import { areQaMutationsAllowed, isQaReadOnly } from './qa-config';
import { redactError } from './redact';

export interface DataTreeImportResult {
  success: boolean;
  recordsImported: number;
  error?: string;
}

export async function importDataTreeSafe(
  conn: Pick<Connection, 'instanceUrl' | 'query'>,
  targetOrgAlias: string,
  planFilePath: string,
  execFn: typeof execFileSync = execFileSync,
): Promise<DataTreeImportResult> {
  if (isQaReadOnly() || !areQaMutationsAllowed()) {
    throw new Error(
      'DataTreeSeeder refused: mutations are disabled. Pass --allow-mutations (and ensure --read-only is off) to import data trees.',
    );
  }

  // HC-1: Always verify org allowlist & non-Prod before DML import
  await verifyApprovedOrg(conn, 'startup');

  const resolvedPlan = path.resolve(planFilePath);
  if (!fs.existsSync(resolvedPlan)) {
    throw new Error(`Data tree plan file not found: ${resolvedPlan}`);
  }

  try {
    const raw = execFn(
      'sf',
      ['data', 'import', 'tree', '--plan', resolvedPlan, '--target-org', targetOrgAlias, '--json'],
      { encoding: 'utf8', stdio: ['pipe', 'pipe', 'pipe'] },
    );
    const parsed = JSON.parse(String(raw)) as { status?: number; result?: unknown[] };
    const count = Array.isArray(parsed.result) ? parsed.result.length : 0;
    return { success: parsed.status === 0, recordsImported: count };
  } catch (err) {
    return { success: false, recordsImported: 0, error: redactError(err) };
  }
}
