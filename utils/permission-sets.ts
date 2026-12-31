import type { Connection } from 'jsforce';
import { soqlInList, validateSalesforceId } from './soql';

export interface EffectiveParentPermissionSetIds {
  profilePermissionSetId: string | null;
  assignedPermissionSetIds: string[];
  allParentIds: string[];
}

export interface PermissionSetTabSettingRow {
  Name: string;
  Visibility: string;
  ParentId: string;
}

/**
 * Resolve the Profile-owned PermissionSet Id (`0PS...`) for a given ProfileId (`00e...`).
 * In Salesforce, ObjectPermissions.ParentId and FieldPermissions.ParentId always reference
 * PermissionSet.Id (never Profile.Id directly).
 */
export async function resolveProfilePermissionSetId(
  conn: Connection,
  profileId: string,
): Promise<string | null> {
  const validProfileId = validateSalesforceId(profileId);
  const res = await conn.query<{ Id: string }>(
    `SELECT Id FROM PermissionSet WHERE IsOwnedByProfile = true AND ProfileId = '${validProfileId}' LIMIT 1`,
  );
  return res.records[0]?.Id ?? null;
}

/**
 * All PermissionSet Ids for a user: direct assignments + all PS ids from assigned Permission Set Groups.
 */
export async function collectExpandedPermissionSetIds(
  conn: Connection,
  userId: string,
): Promise<string[]> {
  const validUserId = validateSalesforceId(userId);
  const ids = new Set<string>();

  const direct = await conn.query<{ PermissionSetId: string }>(
    `SELECT PermissionSetId FROM PermissionSetAssignment WHERE AssigneeId = '${validUserId}'`,
  );
  for (const r of direct.records) {
    if (r.PermissionSetId) ids.add(r.PermissionSetId);
  }

  try {
    const psgRows = await conn.query<{ PermissionSetGroupId: string }>(
      `SELECT PermissionSetGroupId FROM PermissionSetGroupAssignment WHERE AssigneeId = '${validUserId}'`,
    );
    const groupIds = psgRows.records
      .map((r) => r.PermissionSetGroupId)
      .filter((id): id is string => Boolean(id));

    if (groupIds.length > 0) {
      const comps = await conn.query<{ PermissionSetId: string }>(
        `SELECT PermissionSetId FROM PermissionSetGroupComponent WHERE PermissionSetGroupId IN (${soqlInList(groupIds, 'id')})`,
      );
      for (const c of comps.records) {
        if (c.PermissionSetId) ids.add(c.PermissionSetId);
      }
    }
  } catch {
    // PermissionSetGroupAssignment unavailable in some orgs / API versions — direct PS assignments only
  }

  return [...ids].sort();
}

/**
 * Collect both the profile-owned PermissionSet Id and all direct + PSG-expanded PermissionSet Ids.
 */
export async function getEffectiveParentPermissionSetIds(
  conn: Connection,
  userId: string,
  profileId: string,
): Promise<EffectiveParentPermissionSetIds> {
  const [profilePermissionSetId, assignedPermissionSetIds] = await Promise.all([
    resolveProfilePermissionSetId(conn, profileId),
    collectExpandedPermissionSetIds(conn, userId),
  ]);

  const set = new Set<string>(assignedPermissionSetIds);
  if (profilePermissionSetId) set.add(profilePermissionSetId);

  return {
    profilePermissionSetId,
    assignedPermissionSetIds,
    allParentIds: [...set].sort(),
  };
}

/**
 * Query PermissionSetTabSetting rows for a persona's permission set & PSG-component IDs.
 */
export async function queryPermissionSetTabSettings(
  conn: Connection,
  permissionSetIds: readonly string[],
): Promise<PermissionSetTabSettingRow[]> {
  if (permissionSetIds.length === 0) return [];
  try {
    const inList = soqlInList(permissionSetIds, 'id');
    const res = await conn.query<PermissionSetTabSettingRow>(
      `SELECT Name, Visibility, ParentId FROM PermissionSetTabSetting WHERE ParentId IN (${inList})`,
    );
    return res.records;
  } catch (err) {
    console.warn(`Could not query PermissionSetTabSetting: ${err}`);
    return [];
  }
}
