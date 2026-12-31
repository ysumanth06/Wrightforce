import * as fs from 'fs';
import * as path from 'path';
import * as crypto from 'crypto';
import type { Connection } from 'jsforce';
import { getAdminConnection, loadPersonas, type Persona } from './auth';
import { getEffectiveParentPermissionSetIds } from './permission-sets';
import { quoteSoqlString, soqlInList, validateApiName, validateSalesforceId } from './soql';

const CACHE_DIR = path.resolve(__dirname, '..', 'metadata-cache');

// ═══════════════════════════════════════════════════════════
// Types
// ═══════════════════════════════════════════════════════════

export interface FieldPermission {
  Field: string;
  SobjectType: string;
  PermissionsEdit: boolean;
  PermissionsRead: boolean;
  Parent: { Profile?: { Name: string }; Label?: string; IsOwnedByProfile?: boolean };
}

export interface ObjectPermission {
  SobjectType: string;
  PermissionsCreate: boolean;
  PermissionsRead: boolean;
  PermissionsEdit: boolean;
  PermissionsDelete: boolean;
  PermissionsViewAllRecords: boolean;
  PermissionsModifyAllRecords: boolean;
  Parent: { Profile?: { Name: string }; Label?: string; IsOwnedByProfile?: boolean };
}

export interface ValidationRuleInfo {
  Id: string;
  ValidationName: string;
  EntityDefinitionId: string;
  EntityDefinition?: { QualifiedApiName: string };
  Active: boolean;
  ErrorMessage: string;
  ErrorDisplayField?: string;
  Description?: string;
  Metadata?: { errorConditionFormula: string };
}

export interface PicklistInfo {
  fieldApiName: string;
  objectApiName: string;
  values: PicklistValue[];
  controllerName?: string;
  isDependentPicklist: boolean;
}

export interface PicklistValue {
  label: string;
  value: string;
  isActive: boolean;
  isDefaultValue: boolean;
}

export interface RecordTypeInfo {
  Id: string;
  Name: string;
  DeveloperName: string;
  SobjectType: string;
  IsActive: boolean;
  Description?: string;
}

export interface TabVisibility {
  Name: string;
  Visibility: string;
  Profile: string;
}

export interface ProfileLayoutAssignment {
  Layout: { Name: string };
  RecordType?: { Name: string; DeveloperName: string };
  Profile: { Name: string };
}

export interface OrgWideDefaultInfo {
  QualifiedApiName: string;
  InternalSharingModel: string;
  ExternalSharingModel: string;
}

export interface RoleInfo {
  Id: string;
  Name: string;
  DeveloperName: string;
  ParentRoleId?: string;
}

export interface FlowInfo {
  Id: string;
  ApiName: string;
  Label: string;
  ProcessType: string;
  Status: string;
  Description?: string;
}

export interface PersonaRecordTypeSnapshot {
  personaName: string;
  objectApiName: string;
  availableRecordTypes: string[];
}

export interface OrgMetadata {
  objects: string[];
  profiles: string[];
  fieldPermissions: FieldPermission[];
  objectPermissions: ObjectPermission[];
  validationRules: ValidationRuleInfo[];
  picklists: PicklistInfo[];
  recordTypes: RecordTypeInfo[];
  tabVisibilities: TabVisibility[];
  layoutAssignments: ProfileLayoutAssignment[];
  orgWideDefaults: OrgWideDefaultInfo[];
  roles: RoleInfo[];
  flows: FlowInfo[];
  effectivePermissionsByPersona?: Record<string, EffectivePermissions>;
  recordTypeAvailabilityByPersona?: PersonaRecordTypeSnapshot[];
  scannedAt: string;
}

// ═══════════════════════════════════════════════════════════
// Cache Management
// ═══════════════════════════════════════════════════════════

function ensureCacheDir(): void {
  if (!fs.existsSync(CACHE_DIR)) {
    fs.mkdirSync(CACHE_DIR, { recursive: true });
  }
}

function cacheKey(objects: readonly string[]): string {
  return [...objects].sort().join('_').replace(/[^a-zA-Z0-9_]/g, '');
}

function personaPermCacheFile(personaName: string): string {
  const slug = personaName.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'persona';
  return path.join(CACHE_DIR, `effective-permissions-${slug}.json`);
}

function assignmentSetSignature(parentIds: readonly string[]): string {
  return crypto.createHash('sha256').update([...parentIds].sort().join(',')).digest('hex').slice(0, 16);
}

interface CachedEffectivePermissions {
  personaName: string;
  assignmentSignature: string;
  cachedAt: string;
  permissions: EffectivePermissions;
}

export function getCachedMetadata(objects: readonly string[]): OrgMetadata | null {
  ensureCacheDir();
  const file = path.join(CACHE_DIR, `${cacheKey(objects)}.json`);
  if (fs.existsSync(file)) {
    try {
      return JSON.parse(fs.readFileSync(file, 'utf8')) as OrgMetadata;
    } catch {
      return null;
    }
  }
  return null;
}

export function saveMetadataCache(objects: readonly string[], data: OrgMetadata): void {
  ensureCacheDir();
  const file = path.join(CACHE_DIR, `${cacheKey(objects)}.json`);
  fs.writeFileSync(file, JSON.stringify(data, null, 2));
}

// ═══════════════════════════════════════════════════════════
// Metadata Queries
// ═══════════════════════════════════════════════════════════

export async function queryFieldPermissions(
  conn: Connection,
  objects: readonly string[],
): Promise<FieldPermission[]> {
  if (objects.length === 0) return [];
  const objectFilter = soqlInList(objects, 'apiName');
  const query = `
    SELECT Field, SobjectType, PermissionsEdit, PermissionsRead,
           Parent.Profile.Name, Parent.Label, Parent.IsOwnedByProfile
    FROM FieldPermissions
    WHERE SobjectType IN (${objectFilter})
    ORDER BY SobjectType, Field
  `;

  const result = await conn.query<FieldPermission>(query);
  return result.records;
}

export async function queryObjectPermissions(
  conn: Connection,
  objects: readonly string[],
): Promise<ObjectPermission[]> {
  if (objects.length === 0) return [];
  const objectFilter = soqlInList(objects, 'apiName');
  const query = `
    SELECT SobjectType, PermissionsCreate, PermissionsRead, PermissionsEdit,
           PermissionsDelete, PermissionsViewAllRecords, PermissionsModifyAllRecords,
           Parent.Profile.Name, Parent.Label, Parent.IsOwnedByProfile
    FROM ObjectPermissions
    WHERE SobjectType IN (${objectFilter})
    ORDER BY SobjectType
  `;

  const result = await conn.query<ObjectPermission>(query);
  return result.records;
}

export async function queryValidationRules(
  conn: Connection,
  objects: readonly string[],
): Promise<ValidationRuleInfo[]> {
  if (objects.length === 0) return [];
  const allRules: ValidationRuleInfo[] = [];

  for (const rawObj of objects) {
    const obj = validateApiName(rawObj);
    try {
      const query = `
        SELECT Id, ValidationName, EntityDefinitionId,
               EntityDefinition.QualifiedApiName, Active,
               ErrorMessage, ErrorDisplayField, Description
        FROM ValidationRule
        WHERE EntityDefinition.QualifiedApiName = ${quoteSoqlString(obj)}
          AND Active = true
      `;
      const result = await conn.tooling.query<ValidationRuleInfo>(query);
      for (const vr of result.records) {
        if (!vr.Metadata?.errorConditionFormula && vr.Id) {
          try {
            const validId = validateSalesforceId(vr.Id);
            const detail = await conn.tooling.query<{ Metadata?: { errorConditionFormula?: string } }>(
              `SELECT Metadata FROM ValidationRule WHERE Id = '${validId}' LIMIT 1`,
            );
            const formula = detail.records[0]?.Metadata?.errorConditionFormula;
            if (formula) {
              vr.Metadata = { errorConditionFormula: formula };
            }
          } catch {
            // Non-fatal: Tooling API Metadata field may be restricted for non-admin sessions
          }
        }
        allRules.push(vr);
      }
    } catch (toolingErr) {
      console.warn(`Could not query ValidationRule for ${obj} via Tooling API: ${toolingErr}`);
    }
  }

  return allRules.sort((a, b) => a.ValidationName.localeCompare(b.ValidationName));
}

export async function queryPicklistValues(
  conn: Connection,
  objects: readonly string[],
): Promise<PicklistInfo[]> {
  const picklists: PicklistInfo[] = [];

  for (const rawObjectName of objects) {
    const objectName = validateApiName(rawObjectName);
    try {
      const describe = await conn.describe(objectName);
      for (const field of describe.fields) {
        if (field.type === 'picklist' || field.type === 'multipicklist') {
          picklists.push({
            fieldApiName: field.name,
            objectApiName: objectName,
            values: (field.picklistValues || []).map((pv: any) => ({
              label: pv.label || pv.value,
              value: pv.value,
              isActive: pv.active,
              isDefaultValue: pv.defaultValue,
            })),
            controllerName: (field as any).controllerName || undefined,
            isDependentPicklist: !!(field as any).controllerName,
          });
        }
      }
    } catch (err) {
      console.warn(`Could not describe ${objectName}: ${err}`);
    }
  }

  return picklists;
}

export async function queryRecordTypes(
  conn: Connection,
  objects: readonly string[],
): Promise<RecordTypeInfo[]> {
  if (objects.length === 0) return [];
  const objectFilter = soqlInList(objects, 'apiName');
  const query = `
    SELECT Id, Name, DeveloperName, SobjectType, IsActive, Description
    FROM RecordType
    WHERE SobjectType IN (${objectFilter}) AND IsActive = true
    ORDER BY SobjectType, Name
  `;

  const result = await conn.query<RecordTypeInfo>(query);
  return result.records;
}

/**
 * Resolve Profile display labels (e.g. "System Administrator", "Standard User") to Metadata API
 * FullNames (e.g. "Admin", "Standard") via the Tooling API.
 */
export async function resolveProfileMetadataFullNames(
  conn: Connection,
  profileLabels: readonly string[],
): Promise<Map<string, string>> {
  const mapping = new Map<string, string>();
  const wellKnownFallback: Record<string, string> = {
    'System Administrator': 'Admin',
    'Standard User': 'Standard',
    'Read Only': 'ReadOnly',
    'Contract Manager': 'ContractManager',
    'Marketing User': 'MarketingProfile',
    'Solution Manager': 'SolutionManager',
  };

  for (const label of profileLabels) {
    try {
      // Tooling API requires single-row retrieval when selecting FullName.
      const res = await conn.tooling.query<{ Name: string; FullName: string }>(
        `SELECT Name, FullName FROM Profile WHERE Name = ${quoteSoqlString(label)} LIMIT 1`,
      );
      const resolved = res.records[0]?.FullName;
      if (resolved) {
        mapping.set(label, resolved);
      } else {
        const fallback = wellKnownFallback[label] || label;
        console.warn(
          `Profile "${label}" was not found in Tooling API Profile query; falling back to "${fallback}".`,
        );
        mapping.set(label, fallback);
      }
    } catch (err) {
      const fallback = wellKnownFallback[label] || label;
      console.warn(
        `Could not resolve Profile FullName for "${label}" via Tooling API (${err}); falling back to "${fallback}".`,
      );
      mapping.set(label, fallback);
    }
  }

  return mapping;
}

export async function queryTabVisibilities(
  conn: Connection,
  profiles: readonly string[],
  profileFullNames?: Map<string, string>,
): Promise<TabVisibility[]> {
  const visibilities: TabVisibility[] = [];
  const fullNameMap = profileFullNames ?? (await resolveProfileMetadataFullNames(conn, profiles));

  for (const profileLabel of profiles) {
    const fullName = fullNameMap.get(profileLabel) || profileLabel;
    try {
      const result = (await conn.metadata.read('Profile', fullName)) as any;
      if (!result || !result.fullName) {
        console.warn(
          `Metadata API returned empty Profile for label "${profileLabel}" (FullName "${fullName}").`,
        );
        continue;
      }
      if (!result.tabVisibilities) {
        console.warn(
          `Profile "${profileLabel}" (FullName "${fullName}") returned no tabVisibilities.`,
        );
        continue;
      }
      const tabs = Array.isArray(result.tabVisibilities)
        ? result.tabVisibilities
        : [result.tabVisibilities];

      for (const tab of tabs) {
        if (!tab?.tab) continue;
        visibilities.push({
          Name: tab.tab,
          Visibility: tab.visibility,
          Profile: profileLabel,
        });
      }
    } catch (err) {
      console.warn(
        `Could not read profile tabs for "${profileLabel}" (FullName "${fullName}"): ${err}`,
      );
    }
  }

  return visibilities;
}

export async function queryFlows(conn: Connection): Promise<FlowInfo[]> {
  const query = `
    SELECT Id, ApiName, Label, ProcessType, Description
    FROM FlowDefinitionView
    WHERE IsActive = true
    ORDER BY ProcessType, Label
  `;

  try {
    const result = await conn.query<any>(query);
    return result.records.map((r: any) => ({
      Id: r.Id,
      ApiName: r.ApiName,
      Label: r.Label,
      ProcessType: r.ProcessType,
      Status: 'Active',
      Description: r.Description,
    }));
  } catch {
    console.warn('Could not query FlowDefinitionView.');
    return [];
  }
}

export async function queryRoles(conn: Connection): Promise<RoleInfo[]> {
  const query = `SELECT Id, Name, DeveloperName, ParentRoleId FROM UserRole ORDER BY Name`;
  const result = await conn.query<RoleInfo>(query);
  return result.records;
}

/**
 * Query real Org-Wide Defaults (InternalSharingModel / ExternalSharingModel) from EntityDefinition.
 * Replaces the legacy probe that only checked whether a *Share table existed.
 */
export async function queryOrgWideDefaults(
  conn: Connection,
  objects: readonly string[],
): Promise<OrgWideDefaultInfo[]> {
  if (objects.length === 0) return [];
  const inList = soqlInList(objects, 'apiName');
  try {
    const result = await conn.query<OrgWideDefaultInfo>(
      `SELECT QualifiedApiName, InternalSharingModel, ExternalSharingModel FROM EntityDefinition WHERE QualifiedApiName IN (${inList})`,
    );
    return result.records;
  } catch (err) {
    console.warn(`Could not query EntityDefinition OWD: ${err}`);
    return [];
  }
}

export async function queryLayoutAssignments(
  conn: Connection,
  profiles: readonly string[],
  profileFullNames?: Map<string, string>,
): Promise<ProfileLayoutAssignment[]> {
  const assignments: ProfileLayoutAssignment[] = [];
  const fullNameMap = profileFullNames ?? (await resolveProfileMetadataFullNames(conn, profiles));

  for (const profileLabel of profiles) {
    const fullName = fullNameMap.get(profileLabel) || profileLabel;
    try {
      const result = (await conn.metadata.read('Profile', fullName)) as any;
      if (!result || !result.fullName) {
        console.warn(
          `Metadata API returned empty Profile for layoutAssignments: "${profileLabel}" (FullName "${fullName}").`,
        );
        continue;
      }
      if (!result.layoutAssignments) {
        console.warn(
          `Profile "${profileLabel}" (FullName "${fullName}") returned no layoutAssignments.`,
        );
        continue;
      }
      const layoutList = Array.isArray(result.layoutAssignments)
        ? result.layoutAssignments
        : [result.layoutAssignments];

      for (const la of layoutList) {
        if (!la?.layout) continue;
        assignments.push({
          Layout: { Name: la.layout },
          RecordType: la.recordType
            ? { Name: la.recordType, DeveloperName: la.recordType }
            : undefined,
          Profile: { Name: profileLabel },
        });
      }
    } catch (err) {
      console.warn(
        `Could not read layout assignments for "${profileLabel}" (FullName "${fullName}"): ${err}`,
      );
    }
  }

  return assignments;
}

// ═══════════════════════════════════════════════════════════
// Full Scan
// ═══════════════════════════════════════════════════════════

export interface ScanOptions {
  objects: string[];
  profiles?: string[];
  personas?: Persona[];
  refresh?: boolean;
}

async function deriveProfilesFromPersonas(
  conn: Connection,
  personas: readonly Persona[],
): Promise<string[]> {
  const profileSet = new Set<string>();
  for (const p of personas) {
    const setup = await queryPersonaSetup(conn, p.username);
    if (setup?.profileName) {
      profileSet.add(setup.profileName);
    } else if (p.expected.profile) {
      console.warn(
        `Warning: user "${p.username}" for persona "${p.name}" not found; skipping profile derivation for this persona.`,
      );
    }
  }
  return [...profileSet];
}

export async function scanOrgMetadata(options: ScanOptions): Promise<OrgMetadata> {
  const { objects, profiles: inputProfiles, personas: inputPersonas, refresh } = options;
  const validatedObjects = objects.map((o) => validateApiName(o));

  if (!refresh) {
    const cached = getCachedMetadata(validatedObjects);
    if (cached) {
      console.log(`Using cached metadata (scanned at ${cached.scannedAt})`);
      return cached;
    }
  }

  console.log(`Scanning QA org metadata for: ${validatedObjects.join(', ')}...`);
  const conn = await getAdminConnection();
  const personas = inputPersonas ?? loadPersonas();

  const profiles =
    inputProfiles && inputProfiles.length > 0
      ? inputProfiles
      : await deriveProfilesFromPersonas(conn, personas);

  if (profiles.length === 0) {
    console.warn('Warning: no profiles resolved from personas.json; tab and layout scans will be empty.');
  }

  const profileFullNames =
    profiles.length > 0 ? await resolveProfileMetadataFullNames(conn, profiles) : new Map<string, string>();

  console.log('  Querying field permissions...');
  const fieldPermissions = await queryFieldPermissions(conn, validatedObjects);

  console.log('  Querying object permissions...');
  const objectPermissions = await queryObjectPermissions(conn, validatedObjects);

  console.log('  Querying validation rules...');
  const validationRules = await queryValidationRules(conn, validatedObjects);

  console.log('  Querying picklist values...');
  const picklists = await queryPicklistValues(conn, validatedObjects);

  console.log('  Querying record types...');
  const recordTypes = await queryRecordTypes(conn, validatedObjects);

  console.log('  Querying tab visibilities...');
  const tabVisibilities = await queryTabVisibilities(conn, profiles, profileFullNames);

  console.log('  Querying layout assignments...');
  const layoutAssignments = await queryLayoutAssignments(conn, profiles, profileFullNames);

  console.log('  Querying flows...');
  const flows = await queryFlows(conn);

  console.log('  Querying roles...');
  const roles = await queryRoles(conn);

  console.log('  Querying org-wide defaults...');
  const orgWideDefaults = await queryOrgWideDefaults(conn, validatedObjects);

  const effectivePermissionsByPersona: Record<string, EffectivePermissions> = {};
  for (const persona of personas) {
    const eff = await queryEffectivePermissions(conn, persona, { refresh });
    if (eff) {
      effectivePermissionsByPersona[persona.name] = eff;
    }
  }

  const metadata: OrgMetadata = {
    objects: validatedObjects,
    profiles,
    fieldPermissions,
    objectPermissions,
    validationRules,
    picklists,
    recordTypes,
    tabVisibilities,
    layoutAssignments,
    orgWideDefaults,
    roles,
    flows,
    effectivePermissionsByPersona,
    scannedAt: new Date().toISOString(),
  };

  saveMetadataCache(validatedObjects, metadata);
  console.log(`Metadata scan complete. Cached for future runs.`);
  return metadata;
}

// ═══════════════════════════════════════════════════════════
// Metadata Diff (Drift Detection)
// ═══════════════════════════════════════════════════════════

export interface MetadataDiff {
  addedFields: string[];
  removedFields: string[];
  changedFLS: string[];
  addedVRs: string[];
  removedVRs: string[];
  addedPicklistValues: string[];
  removedPicklistValues: string[];
  addedRecordTypes: string[];
  removedRecordTypes: string[];
  changedTabVisibilities: string[];
  changedLayoutAssignments: string[];
  changedRecordTypeAvailability: string[];
  changedObjectPermissions: string[];
}

export function compareMetadata(
  previous: OrgMetadata,
  current: OrgMetadata,
): MetadataDiff {
  const prevFields = new Set(previous.fieldPermissions.map((f) => f.Field));
  const currFields = new Set(current.fieldPermissions.map((f) => f.Field));

  const addedFields = [...currFields].filter((f) => !prevFields.has(f)).sort();
  const removedFields = [...prevFields].filter((f) => !currFields.has(f)).sort();

  const changedFLS: string[] = [];
  for (const curr of current.fieldPermissions) {
    const prev = previous.fieldPermissions.find(
      (p) =>
        p.Field === curr.Field &&
        p.Parent?.Profile?.Name === curr.Parent?.Profile?.Name &&
        p.Parent?.Label === curr.Parent?.Label,
    );
    if (
      prev &&
      (prev.PermissionsEdit !== curr.PermissionsEdit || prev.PermissionsRead !== curr.PermissionsRead)
    ) {
      const owner = curr.Parent?.Profile?.Name || curr.Parent?.Label || 'Unknown';
      changedFLS.push(
        `${curr.Field} (${owner}): ` +
          `read ${prev.PermissionsRead} -> ${curr.PermissionsRead}, ` +
          `edit ${prev.PermissionsEdit} -> ${curr.PermissionsEdit}`,
      );
    }
  }

  const prevVRs = new Set(
    previous.validationRules.map((v) => `${v.EntityDefinition?.QualifiedApiName || v.EntityDefinitionId}.${v.ValidationName}`),
  );
  const currVRs = new Set(
    current.validationRules.map((v) => `${v.EntityDefinition?.QualifiedApiName || v.EntityDefinitionId}.${v.ValidationName}`),
  );
  const addedVRs = [...currVRs].filter((v) => !prevVRs.has(v)).sort();
  const removedVRs = [...prevVRs].filter((v) => !currVRs.has(v)).sort();

  const prevPicklists = new Set(
    previous.picklists.flatMap((p) =>
      p.values.filter((v) => v.isActive).map((v) => `${p.objectApiName}.${p.fieldApiName}:${v.value}`),
    ),
  );
  const currPicklists = new Set(
    current.picklists.flatMap((p) =>
      p.values.filter((v) => v.isActive).map((v) => `${p.objectApiName}.${p.fieldApiName}:${v.value}`),
    ),
  );
  const addedPicklistValues = [...currPicklists].filter((v) => !prevPicklists.has(v)).sort();
  const removedPicklistValues = [...prevPicklists].filter((v) => !currPicklists.has(v)).sort();

  const prevRTs = new Set(previous.recordTypes.map((r) => `${r.SobjectType}.${r.DeveloperName}`));
  const currRTs = new Set(current.recordTypes.map((r) => `${r.SobjectType}.${r.DeveloperName}`));
  const addedRecordTypes = [...currRTs].filter((r) => !prevRTs.has(r)).sort();
  const removedRecordTypes = [...prevRTs].filter((r) => !currRTs.has(r)).sort();

  // Tab visibility changes
  const changedTabVisibilities: string[] = [];
  const prevTabMap = new Map(previous.tabVisibilities.map((t) => [`${t.Profile}::${t.Name}`, t.Visibility]));
  const currTabMap = new Map(current.tabVisibilities.map((t) => [`${t.Profile}::${t.Name}`, t.Visibility]));
  const allTabKeys = new Set([...prevTabMap.keys(), ...currTabMap.keys()]);
  for (const key of [...allTabKeys].sort()) {
    const pVal = prevTabMap.get(key) ?? 'None';
    const cVal = currTabMap.get(key) ?? 'None';
    if (pVal !== cVal) {
      const [profile, tab] = key.split('::');
      changedTabVisibilities.push(`${tab} (${profile}): ${pVal} -> ${cVal}`);
    }
  }

  // Layout assignment changes
  const changedLayoutAssignments: string[] = [];
  const layoutKey = (la: ProfileLayoutAssignment) =>
    `${la.Profile.Name}::${la.RecordType?.DeveloperName || 'Master'}::${la.Layout.Name}`;
  const prevLayouts = new Set(previous.layoutAssignments.map(layoutKey));
  const currLayouts = new Set(current.layoutAssignments.map(layoutKey));
  for (const k of [...currLayouts].sort()) {
    if (!prevLayouts.has(k)) {
      const [profile, rt, layout] = k.split('::');
      changedLayoutAssignments.push(`+ ${layout} (${profile}, RT=${rt})`);
    }
  }
  for (const k of [...prevLayouts].sort()) {
    if (!currLayouts.has(k)) {
      const [profile, rt, layout] = k.split('::');
      changedLayoutAssignments.push(`- ${layout} (${profile}, RT=${rt})`);
    }
  }

  // Record type availability changes per persona
  const changedRecordTypeAvailability: string[] = [];
  const prevRtSnap = new Map(
    (previous.recordTypeAvailabilityByPersona || []).map((s) => [
      `${s.personaName}::${s.objectApiName}`,
      [...s.availableRecordTypes].sort().join(','),
    ]),
  );
  const currRtSnap = new Map(
    (current.recordTypeAvailabilityByPersona || []).map((s) => [
      `${s.personaName}::${s.objectApiName}`,
      [...s.availableRecordTypes].sort().join(','),
    ]),
  );
  for (const key of [...new Set([...prevRtSnap.keys(), ...currRtSnap.keys()])].sort()) {
    const pVal = prevRtSnap.get(key) ?? '';
    const cVal = currRtSnap.get(key) ?? '';
    if (pVal !== cVal) {
      const [persona, obj] = key.split('::');
      changedRecordTypeAvailability.push(`${obj} (${persona}): [${pVal}] -> [${cVal}]`);
    }
  }

  // Object permission changes per persona
  const changedObjectPermissions: string[] = [];
  const prevEff = previous.effectivePermissionsByPersona || {};
  const currEff = current.effectivePermissionsByPersona || {};
  const allPersonas = [...new Set([...Object.keys(prevEff), ...Object.keys(currEff)])].sort();
  const fmtCrud = (op?: EffectiveObjectPermission) =>
    op
      ? `C:${op.PermissionsCreate} R:${op.PermissionsRead} E:${op.PermissionsEdit} D:${op.PermissionsDelete} VA:${op.PermissionsViewAllRecords} MA:${op.PermissionsModifyAllRecords}`
      : 'none';

  for (const personaName of allPersonas) {
    const prevByObj = new Map((prevEff[personaName]?.objectAccess || []).map((o) => [o.SobjectType, o]));
    const currByObj = new Map((currEff[personaName]?.objectAccess || []).map((o) => [o.SobjectType, o]));
    for (const obj of [...new Set([...prevByObj.keys(), ...currByObj.keys()])].sort()) {
      const pStr = fmtCrud(prevByObj.get(obj));
      const cStr = fmtCrud(currByObj.get(obj));
      if (pStr !== cStr) {
        changedObjectPermissions.push(`${obj} (${personaName}): ${pStr} -> ${cStr}`);
      }
    }
  }

  return {
    addedFields,
    removedFields,
    changedFLS,
    addedVRs,
    removedVRs,
    addedPicklistValues,
    removedPicklistValues,
    addedRecordTypes,
    removedRecordTypes,
    changedTabVisibilities,
    changedLayoutAssignments,
    changedRecordTypeAvailability,
    changedObjectPermissions,
  };
}

export function hasMetadataChanges(diff: MetadataDiff): boolean {
  return (
    diff.addedFields.length > 0 ||
    diff.removedFields.length > 0 ||
    diff.changedFLS.length > 0 ||
    diff.addedVRs.length > 0 ||
    diff.removedVRs.length > 0 ||
    diff.addedPicklistValues.length > 0 ||
    diff.removedPicklistValues.length > 0 ||
    diff.addedRecordTypes.length > 0 ||
    diff.removedRecordTypes.length > 0 ||
    diff.changedTabVisibilities.length > 0 ||
    diff.changedLayoutAssignments.length > 0 ||
    diff.changedRecordTypeAvailability.length > 0 ||
    diff.changedObjectPermissions.length > 0
  );
}

/**
 * Extract the distinct object API names impacted by a MetadataDiff (used by `--regenerate`).
 */
export function getChangedObjects(diff: MetadataDiff, candidateObjects: readonly string[]): string[] {
  const candidateSet = new Set(candidateObjects);
  const changed = new Set<string>();

  const addIfCandidate = (obj?: string) => {
    if (obj && candidateSet.has(obj)) changed.add(obj);
  };

  for (const entry of [
    ...diff.addedFields,
    ...diff.removedFields,
    ...diff.changedFLS,
    ...diff.addedVRs,
    ...diff.removedVRs,
    ...diff.addedPicklistValues,
    ...diff.removedPicklistValues,
    ...diff.addedRecordTypes,
    ...diff.removedRecordTypes,
  ]) {
    addIfCandidate(entry.split('.')[0]?.trim());
  }

  for (const entry of [...diff.changedRecordTypeAvailability, ...diff.changedObjectPermissions]) {
    addIfCandidate(entry.split(' ')[0]?.trim());
  }

  for (const entry of diff.changedLayoutAssignments) {
    const cleaned = entry.replace(/^[+-]\s*/, '');
    addIfCandidate(cleaned.split('-')[0]?.trim());
  }

  return [...changed].sort();
}

export function printDiff(diff: MetadataDiff): void {
  if (!hasMetadataChanges(diff)) {
    console.log('No metadata drift detected.');
    return;
  }

  console.log('\n=== METADATA DRIFT DETECTED ===\n');

  const sections: Array<[string, string, string[]]> = [
    ['+', 'new field(s)', diff.addedFields],
    ['-', 'removed field(s)', diff.removedFields],
    ['~', 'FLS change(s)', diff.changedFLS],
    ['+', 'new validation rule(s)', diff.addedVRs],
    ['-', 'removed validation rule(s)', diff.removedVRs],
    ['+', 'new picklist value(s)', diff.addedPicklistValues],
    ['-', 'removed picklist value(s)', diff.removedPicklistValues],
    ['+', 'new record type(s)', diff.addedRecordTypes],
    ['-', 'removed record type(s)', diff.removedRecordTypes],
    ['~', 'tab visibility change(s)', diff.changedTabVisibilities],
    ['~', 'layout assignment change(s)', diff.changedLayoutAssignments],
    ['~', 'record type availability change(s)', diff.changedRecordTypeAvailability],
    ['~', 'object permission change(s)', diff.changedObjectPermissions],
  ];

  for (const [symbol, label, items] of sections) {
    if (items.length > 0) {
      console.log(`${symbol} ${items.length} ${label}:`);
      items.forEach((item) => console.log(`  ${symbol} ${item}`));
    }
  }
}

// ═══════════════════════════════════════════════════════════
// Persona setup & effective permissions (Profile + PS + PSG)
// ═══════════════════════════════════════════════════════════

export interface PersonaSetup {
  userId: string;
  username: string;
  isActive: boolean;
  profileId: string;
  profileName: string;
  permissionsApiUserOnly: boolean;
  userLicenseName: string;
  roleId: string | null;
  roleName: string | null;
  permissionSetNames: string[];
  debugModeEnabled?: boolean;
  languageLocaleKey?: string;
}

/** True when a Salesforce User LanguageLocaleKey is English (`en_*` or `en`), or omitted. */
export function isSupportedEnglishLocale(languageLocaleKey: string | undefined | null): boolean {
  const trimmed = (languageLocaleKey || '').trim().toLowerCase();
  if (!trimmed) return true;
  return trimmed === 'en' || trimmed.startsWith('en_');
}

export interface EffectiveObjectPermission {
  SobjectType: string;
  PermissionsCreate: boolean;
  PermissionsRead: boolean;
  PermissionsEdit: boolean;
  PermissionsDelete: boolean;
  PermissionsViewAllRecords: boolean;
  PermissionsModifyAllRecords: boolean;
}

export interface EffectiveFieldPermission {
  SobjectType: string;
  Field: string;
  PermissionsRead: boolean;
  PermissionsEdit: boolean;
}

export interface EffectivePermissions {
  personaName: string;
  objectAccess: EffectiveObjectPermission[];
  fieldAccess: EffectiveFieldPermission[];
}

function mergeBool(a: boolean, b: boolean): boolean {
  return a || b;
}

function mergeObjectPerms(
  rows: Array<{
    SobjectType: string;
    PermissionsCreate: boolean;
    PermissionsRead: boolean;
    PermissionsEdit: boolean;
    PermissionsDelete: boolean;
    PermissionsViewAllRecords: boolean;
    PermissionsModifyAllRecords: boolean;
  }>,
): Map<string, EffectiveObjectPermission> {
  const map = new Map<string, EffectiveObjectPermission>();
  for (const r of rows) {
    const key = r.SobjectType;
    const prev = map.get(key);
    if (!prev) {
      map.set(key, { ...r });
    } else {
      map.set(key, {
        SobjectType: r.SobjectType,
        PermissionsCreate: mergeBool(prev.PermissionsCreate, r.PermissionsCreate),
        PermissionsRead: mergeBool(prev.PermissionsRead, r.PermissionsRead),
        PermissionsEdit: mergeBool(prev.PermissionsEdit, r.PermissionsEdit),
        PermissionsDelete: mergeBool(prev.PermissionsDelete, r.PermissionsDelete),
        PermissionsViewAllRecords: mergeBool(
          prev.PermissionsViewAllRecords,
          r.PermissionsViewAllRecords,
        ),
        PermissionsModifyAllRecords: mergeBool(
          prev.PermissionsModifyAllRecords,
          r.PermissionsModifyAllRecords,
        ),
      });
    }
  }
  return map;
}

function mergeFieldPerms(
  rows: Array<{
    SobjectType: string;
    Field: string;
    PermissionsRead: boolean;
    PermissionsEdit: boolean;
  }>,
): Map<string, EffectiveFieldPermission> {
  const map = new Map<string, EffectiveFieldPermission>();
  for (const r of rows) {
    const key = `${r.SobjectType}.${r.Field}`;
    const prev = map.get(key);
    if (!prev) {
      map.set(key, { ...r });
    } else {
      map.set(key, {
        SobjectType: r.SobjectType,
        Field: r.Field,
        PermissionsRead: mergeBool(prev.PermissionsRead, r.PermissionsRead),
        PermissionsEdit: mergeBool(prev.PermissionsEdit, r.PermissionsEdit),
      });
    }
  }
  return map;
}

/**
 * Query live User active flag, Profile (including API-only & UserLicense), Role, and Permission Sets.
 */
export async function queryPersonaSetup(
  conn: Connection,
  username: string,
): Promise<PersonaSetup | null> {
  const uq = await conn.query<{
    Id: string;
    Username: string;
    IsActive: boolean;
    ProfileId: string;
    Profile: {
      Name: string;
      PermissionsApiUserOnly?: boolean;
      UserLicense?: { Name?: string } | null;
    };
    UserRoleId?: string | null;
    UserRole?: { Name: string } | null;
    UserPreferencesUserDebugModePref?: boolean;
    LanguageLocaleKey?: string;
  }>(
    `SELECT Id, Username, IsActive, ProfileId, Profile.Name, Profile.PermissionsApiUserOnly, Profile.UserLicense.Name, UserRoleId, UserRole.Name, UserPreferencesUserDebugModePref, LanguageLocaleKey FROM User WHERE Username = ${quoteSoqlString(username)} LIMIT 1`,
  );
  if (uq.records.length === 0) return null;
  const u = uq.records[0];
  const validUid = validateSalesforceId(u.Id);
  const psq = await conn.query<{ PermissionSet: { Name: string } }>(
    `SELECT PermissionSet.Name FROM PermissionSetAssignment WHERE AssigneeId = '${validUid}'`,
  );
  const permissionSetNames = psq.records.map((r) => r.PermissionSet?.Name).filter(Boolean) as string[];
  return {
    userId: u.Id,
    username: u.Username,
    isActive: Boolean(u.IsActive),
    profileId: u.ProfileId,
    profileName: u.Profile?.Name || '',
    permissionsApiUserOnly: Boolean(u.Profile?.PermissionsApiUserOnly),
    userLicenseName: u.Profile?.UserLicense?.Name || '',
    roleId: u.UserRoleId ?? null,
    roleName: u.UserRole?.Name ?? null,
    permissionSetNames,
    debugModeEnabled: Boolean(u.UserPreferencesUserDebugModePref),
    languageLocaleKey: u.LanguageLocaleKey || undefined,
  };
}

/**
 * Union of ObjectPermissions and FieldPermissions from Profile's backing PermissionSet +
 * direct Permission Sets + Permission Set Group components.
 * Cached per persona alongside metadata cache, keyed by persona name and assignment set.
 * Returns `null` (with a clear warning) when the persona's User cannot be found — never falls back to "no access".
 */
export async function queryEffectivePermissions(
  conn: Connection,
  persona: Persona,
  options: { refresh?: boolean; setup?: PersonaSetup | null } = {},
): Promise<EffectivePermissions | null> {
  const setup = options.setup !== undefined ? options.setup : await queryPersonaSetup(conn, persona.username);
  if (!setup) {
    console.warn(
      `Warning: persona "${persona.name}" (username "${persona.username}") not found in org; skipping persona rather than assuming no access.`,
    );
    return null;
  }

  const { allParentIds } = await getEffectiveParentPermissionSetIds(conn, setup.userId, setup.profileId);
  if (allParentIds.length === 0) {
    console.warn(
      `Warning: persona "${persona.name}" has no resolvable Profile/PermissionSet parent IDs; skipping.`,
    );
    return null;
  }

  const sig = assignmentSetSignature(allParentIds);
  const cacheFile = personaPermCacheFile(persona.name);

  if (!options.refresh && fs.existsSync(cacheFile)) {
    try {
      const cached = JSON.parse(fs.readFileSync(cacheFile, 'utf8')) as CachedEffectivePermissions;
      if (cached.personaName === persona.name && cached.assignmentSignature === sig) {
        return cached.permissions;
      }
    } catch {
      // ignore corrupted cache
    }
  }

  const inList = soqlInList(allParentIds, 'id');
  const opQ = await conn.query<{
    SobjectType: string;
    PermissionsCreate: boolean;
    PermissionsRead: boolean;
    PermissionsEdit: boolean;
    PermissionsDelete: boolean;
    PermissionsViewAllRecords: boolean;
    PermissionsModifyAllRecords: boolean;
  }>(
    `SELECT SobjectType, PermissionsCreate, PermissionsRead, PermissionsEdit, PermissionsDelete, PermissionsViewAllRecords, PermissionsModifyAllRecords FROM ObjectPermissions WHERE ParentId IN (${inList})`,
  );

  const fpQ = await conn.query<{
    SobjectType: string;
    Field: string;
    PermissionsRead: boolean;
    PermissionsEdit: boolean;
  }>(
    `SELECT SobjectType, Field, PermissionsRead, PermissionsEdit FROM FieldPermissions WHERE ParentId IN (${inList})`,
  );

  const permissions: EffectivePermissions = {
    personaName: persona.name,
    objectAccess: [...mergeObjectPerms(opQ.records).values()],
    fieldAccess: [...mergeFieldPerms(fpQ.records).values()],
  };

  try {
    ensureCacheDir();
    const payload: CachedEffectivePermissions = {
      personaName: persona.name,
      assignmentSignature: sig,
      cachedAt: new Date().toISOString(),
      permissions,
    };
    fs.writeFileSync(cacheFile, JSON.stringify(payload, null, 2));
  } catch {
    // non-fatal cache write failure
  }

  return permissions;
}

export { normalizeFieldApiName } from './selectors';
