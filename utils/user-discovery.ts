/**
 * Dynamic Test User Discovery, UserRecordAccess Probe & Access-Path Sampling (HC-7).
 *
 * Adapted from `sf-qa-tcr` (users.py, access.py, selection.py):
 * - Discovers active users with "Test" in display name (never writes usernames to shareable JSON)
 * - Expands PermissionSet & PermissionSetGroup assignments in batches of 100
 * - Optionally probes UserRecordAccess (1 query per user) for target record IDs
 * - Deduplicates users by `Profile | sorted(PS - generic) | sorted(PSG)`
 * - Enforces HC-7 soft caps (>10 confirm count, >20 confirm count + justification)
 */

import type { Connection } from 'jsforce';
import { EXIT_CODE_CONFIG_OR_ALLOWLIST, SF_ID_RE } from './org-guard';
import { redactError } from './redact';
import { soqlInList, validateSalesforceId } from './soql';

export interface DiscoveredTestUser {
  id: string;
  name: string;
  profile: string;
  role: string;
  permissionSets: string[];
  permissionSetGroups: string[];
}

export interface UserDiscoveryResult {
  cacheMeta: {
    alias: string;
    orgId15: string;
    queriedOn: string;
  };
  note: string;
  users: DiscoveredTestUser[];
}

export interface RecordReadStatus {
  recordId: string;
  hasReadAccess: boolean;
  maxAccessLevel: string;
}

export interface UserAccessRow {
  userId: string;
  name: string;
  profile: string;
  permissionSets: string[];
  permissionSetGroups: string[];
  reads: Record<string, RecordReadStatus>;
  error?: string;
}

export interface AccessMatrixResult {
  users: Record<string, UserAccessRow>;
  capableByLabel: Record<string, string[]>;
  anyCapable: string[];
  recordCount: number;
  userCount: number;
}

export type SoftCapLevel = 'ok' | 'over_10' | 'over_20';

export interface SelectedUserEntry {
  user: DiscoveredTestUser;
  pathKey: string;
  readableLabels: string[];
}

export interface UserSelectionResult {
  mode: 'sample' | 'exhaustive';
  eligibleCount: number;
  selected: SelectedUserEntry[];
  softCap: SoftCapLevel;
}

export class SoftCapError extends Error {
  public readonly exitCode = EXIT_CODE_CONFIG_OR_ALLOWLIST;
  public readonly softCap: SoftCapLevel;

  constructor(softCap: SoftCapLevel, message: string) {
    super(message);
    this.name = 'SoftCapError';
    this.softCap = softCap;
  }
}

/**
 * Discover active users whose Name contains "Test" and their non-profile PS / PSG assignments.
 * Never returns or persists usernames.
 */
export async function discoverTestUsers(
  conn: Pick<Connection, 'query'>,
  meta: { alias: string; orgId15: string },
): Promise<UserDiscoveryResult> {
  const userRes = await conn.query<{
    Id: string;
    Name: string;
    Profile?: { Name?: string } | null;
    UserRole?: { Name?: string } | null;
    IsActive: boolean;
  }>(
    `SELECT Id, Name, Profile.Name, UserRole.Name, IsActive FROM User WHERE IsActive = true AND Name LIKE '%Test%' ORDER BY Name`,
  );

  const users: DiscoveredTestUser[] = (userRes.records || []).map((u) => ({
    id: u.Id,
    name: u.Name,
    profile: u.Profile?.Name || '',
    role: u.UserRole?.Name || '',
    permissionSets: [],
    permissionSetGroups: [],
  }));

  const byId = new Map(users.map((u) => [u.id, u]));
  const allIds = users.map((u) => u.id);

  // Batch PermissionSetAssignment queries by 100 user IDs
  for (let i = 0; i < allIds.length; i += 100) {
    const batch = allIds.slice(i, i + 100);
    const inClause = soqlInList(batch, 'id');
    const psaRes = await conn.query<{
      AssigneeId: string;
      PermissionSet?: { Name?: string; IsOwnedByProfile?: boolean } | null;
      PermissionSetGroup?: { DeveloperName?: string } | null;
    }>(
      `SELECT AssigneeId, PermissionSet.Name, PermissionSetGroup.DeveloperName FROM PermissionSetAssignment WHERE AssigneeId IN (${inClause}) AND PermissionSet.IsOwnedByProfile = false`,
    );

    for (const row of psaRes.records || []) {
      const target = byId.get(row.AssigneeId);
      if (!target) continue;
      if (row.PermissionSetGroup?.DeveloperName) {
        target.permissionSetGroups.push(row.PermissionSetGroup.DeveloperName);
      } else if (row.PermissionSet?.Name) {
        target.permissionSets.push(row.PermissionSet.Name);
      }
    }
  }

  for (const u of users) {
    u.permissionSets = [...new Set(u.permissionSets)].sort();
    u.permissionSetGroups = [...new Set(u.permissionSetGroups)].sort();
  }

  return {
    cacheMeta: {
      alias: meta.alias,
      orgId15: meta.orgId15,
      queriedOn: new Date().toISOString().slice(0, 10),
    },
    note: 'candidate inventory only; refresh UserRecordAccess before the matrix',
    users,
  };
}

/**
 * Query UserRecordAccess (ONE query per user) across labelled target record IDs.
 * Validates all IDs upfront; per-user errors are recorded (redacted, <=200 chars), never thrown.
 */
export async function queryUserRecordAccess(
  conn: Pick<Connection, 'query'>,
  users: readonly DiscoveredTestUser[],
  records: Record<string, string>,
): Promise<AccessMatrixResult> {
  const entries = Object.entries(records);
  const labelByRecordId = new Map<string, string>();
  const validRecordIds: string[] = [];

  for (const [label, id] of entries) {
    if (!SF_ID_RE.test((id || '').trim())) {
      throw new Error(`Invalid Salesforce Record ID for label "${label}": "${id}"`);
    }
    const cleanId = id.trim();
    validRecordIds.push(cleanId);
    labelByRecordId.set(cleanId.slice(0, 15), label);
  }

  const usersMap: Record<string, UserAccessRow> = {};
  const capableByLabel: Record<string, string[]> = {};
  for (const [label] of entries) capableByLabel[label] = [];
  const anyCapableSet = new Set<string>();

  const recordInClause = validRecordIds.length > 0 ? soqlInList(validRecordIds, 'id') : '';

  for (const user of users) {
    if (!SF_ID_RE.test(user.id)) {
      throw new Error(`Invalid Salesforce User ID: "${user.id}"`);
    }
    const reads: Record<string, RecordReadStatus> = {};
    for (const [label, recId] of entries) {
      reads[label] = { recordId: recId, hasReadAccess: false, maxAccessLevel: 'None' };
    }

    const row: UserAccessRow = {
      userId: user.id,
      name: user.name,
      profile: user.profile,
      permissionSets: [...user.permissionSets],
      permissionSetGroups: [...user.permissionSetGroups],
      reads,
    };

    if (validRecordIds.length > 0) {
      try {
        const res = await conn.query<{
          RecordId: string;
          HasReadAccess: boolean;
          MaxAccessLevel: string;
        }>(
          `SELECT RecordId, HasReadAccess, MaxAccessLevel FROM UserRecordAccess WHERE UserId = '${validateSalesforceId(user.id)}' AND RecordId IN (${recordInClause})`,
        );

        for (const r of res.records || []) {
          const label = labelByRecordId.get(r.RecordId.slice(0, 15));
          if (!label) continue;
          reads[label] = {
            recordId: r.RecordId,
            hasReadAccess: Boolean(r.HasReadAccess),
            maxAccessLevel: r.MaxAccessLevel || 'None',
          };
          if (r.HasReadAccess) {
            capableByLabel[label].push(user.id);
            anyCapableSet.add(user.id);
          }
        }
      } catch (err) {
        row.error = redactError(err).slice(0, 200);
      }
    }

    usersMap[user.id] = row;
  }

  return {
    users: usersMap,
    capableByLabel,
    anyCapable: [...anyCapableSet],
    recordCount: entries.length,
    userCount: users.length,
  };
}

/**
 * Compute deduplication access-path key: `Profile | sorted(PS - generic) | sorted(PSG)`.
 */
export function buildAccessPathKey(
  user: Pick<DiscoveredTestUser, 'profile' | 'permissionSets' | 'permissionSetGroups'>,
  genericPermissionSets: readonly string[] = [],
): string {
  const genericSet = new Set(genericPermissionSets.map((s) => s.trim().toLowerCase()).filter(Boolean));
  const ps = [...new Set(user.permissionSets)]
    .filter((p) => !genericSet.has(p.trim().toLowerCase()))
    .sort()
    .join(',');
  const psg = [...new Set(user.permissionSetGroups)].sort().join(',');
  return `${user.profile.trim()} | ${ps} | ${psg}`;
}

export function evaluateSoftCap(selectedCount: number): SoftCapLevel {
  if (selectedCount > 20) return 'over_20';
  if (selectedCount > 10) return 'over_10';
  return 'ok';
}

/**
 * Select eligible Test users, deduplicating 1 per unique access path in `sample` mode
 * or keeping all in `exhaustive` mode.
 */
export function selectUsersByAccessPath(
  users: readonly DiscoveredTestUser[],
  opts?: {
    access?: AccessMatrixResult;
    requireLabels?: readonly string[];
    genericPermissionSets?: readonly string[];
    mode?: 'sample' | 'exhaustive';
  },
): UserSelectionResult {
  const mode = opts?.mode ?? 'sample';
  const requireLabels = opts?.requireLabels ?? [];
  const generic = opts?.genericPermissionSets ?? [];

  const sortedUsers = [...users].sort((a, b) => a.name.localeCompare(b.name));
  const eligible: Array<{ user: DiscoveredTestUser; readableLabels: string[] }> = [];

  for (const user of sortedUsers) {
    if (!opts?.access) {
      eligible.push({ user, readableLabels: [] });
      continue;
    }

    const row = opts.access.users[user.id];
    const readableLabels = row
      ? Object.entries(row.reads)
          .filter(([, st]) => st.hasReadAccess)
          .map(([lbl]) => lbl)
      : [];

    if (requireLabels.length === 0) {
      if (readableLabels.length > 0 || opts.access.recordCount === 0) {
        eligible.push({ user, readableLabels });
      }
    } else {
      const hasAnyRequired = requireLabels.some((req) => readableLabels.includes(req));
      if (hasAnyRequired) {
        eligible.push({ user, readableLabels });
      }
    }
  }

  const selected: SelectedUserEntry[] = [];
  const seenKeys = new Set<string>();

  for (const item of eligible) {
    const pathKey = buildAccessPathKey(item.user, generic);
    if (mode === 'sample') {
      if (seenKeys.has(pathKey)) continue;
      seenKeys.add(pathKey);
    }
    selected.push({ user: item.user, pathKey, readableLabels: item.readableLabels });
  }

  return {
    mode,
    eligibleCount: eligible.length,
    selected,
    softCap: evaluateSoftCap(selected.length),
  };
}

/**
 * Enforce HC-7 soft caps (>10 requires exact confirmCount; >20 also requires non-empty justification).
 */
export function enforceSoftCap(
  selectedCount: number,
  opts?: { confirmCount?: number; justification?: string },
): SoftCapLevel {
  const level = evaluateSoftCap(selectedCount);
  if (level === 'ok') return level;

  if (opts?.confirmCount !== selectedCount) {
    throw new SoftCapError(
      level,
      `HC-7 soft cap (${level}): ${selectedCount} users selected (>10). Pass --confirm-count ${selectedCount}${
        level === 'over_20' ? ' and --justification "<reason>"' : ''
      } to proceed.`,
    );
  }

  if (level === 'over_20' && !(opts?.justification || '').trim()) {
    throw new SoftCapError(
      level,
      `HC-7 soft cap (over_20): ${selectedCount} users selected (>20). A non-empty --justification "<reason>" is required.`,
    );
  }

  return level;
}
