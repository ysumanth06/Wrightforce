import type { Connection } from 'jsforce';
import { getAdminConnection, getConnection, loadPersonas, type Persona } from '../utils/auth';
import {
  queryEffectivePermissions,
  queryPersonaSetup,
  type EffectiveFieldPermission,
  type EffectiveObjectPermission,
  type EffectivePermissions,
  type OrgMetadata,
  type OrgWideDefaultInfo,
  type PersonaSetup,
  type RoleInfo,
  type TabVisibility,
  type ValidationRuleInfo,
} from '../utils/metadata-scanner';
import {
  getEffectiveParentPermissionSetIds,
  queryPermissionSetTabSettings,
  type PermissionSetTabSettingRow,
} from '../utils/permission-sets';
import {
  buildLicensedNamespacesByPersona,
  loadRegistryForGenerators,
  namespaceFromApiName,
} from '../utils/package-license-gating';
import { getQaConfig } from '../utils/qa-config';
import { fetchDynamicFormsForObjects, type DynamicFormsPageInfo } from '../utils/flexipage-parser';
import { soqlInList, validateApiName, validateSalesforceId } from '../utils/soql';

// ═══════════════════════════════════════════════════════════
// Pure Context Types (Fixture-Testable, Zero Network)
// ═══════════════════════════════════════════════════════════

export interface PersonaFieldDescribe {
  name: string;
  label: string;
  type: string;
  updateable: boolean;
  createable: boolean;
  nillable: boolean;
  autoNumber?: boolean;
  calculated?: boolean;
  defaultedOnCreate?: boolean;
  defaultValue?: unknown;
  defaultValueFormula?: string | null;
  inlineHelpText?: string | null;
  length?: number;
  controllerName?: string | null;
  compoundFieldName?: string | null;
  picklistValues?: Array<{
    label: string;
    value: string;
    active: boolean;
    defaultValue: boolean;
    validFor?: string | null;
  }>;
}

export interface PersonaRecordTypeDescribe {
  recordTypeId: string;
  name: string;
  developerName: string;
  available: boolean;
  defaultRecordTypeMapping: boolean;
  master: boolean;
  active?: boolean;
}

export interface PersonaObjectDescribe {
  name: string;
  label: string;
  createable: boolean;
  queryable: boolean;
  updateable: boolean;
  deletable: boolean;
  fields: PersonaFieldDescribe[];
  recordTypeInfos: PersonaRecordTypeDescribe[];
}

export interface LayoutMetadata {
  objectApiName: string;
  recordTypeId: string;
  fieldApiNames: string[];
  firstSectionFieldApiNames: string[];
  /** Optional rendered UI label overrides from UI API layoutItems (e.g. AssistantName -> "Assistant") */
  fieldLabelsByApiName?: Record<string, string>;
  relatedLists: Array<{ label: string; childSObject?: string }>;
  quickActions: string[];
}

export interface UiApiPicklistValueItem {
  label: string;
  value: string;
  validFor?: number[];
  validForBase64?: string;
}

export interface UiApiPicklistField {
  fieldApiName: string;
  values: UiApiPicklistValueItem[];
  controllerValues: Record<string, number>;
  defaultValue?: { label: string; value: string } | null;
}

export interface TabLabelInfo {
  name: string;
  label: string;
  sobjectName?: string | null;
}

export interface SharingSampleRecord {
  id: string;
  varName: string;
  ownerRoleName?: string | null;
}

export interface ObjectSharingContext {
  objectApiName: string;
  internalSharingModel: string;
  externalSharingModel: string;
  sampledRecords: SharingSampleRecord[];
  /** personaName -> recordId -> access */
  accessByPersona: Record<string, Record<string, { hasRead: boolean; hasEdit: boolean }>>;
}

export interface SkippedPersonaEntry {
  personaName: string;
  reason: string;
}

export interface LicenseSkipEntry {
  personaName: string;
  component: string;
  namespace: string;
  message: string;
}

export interface BaselineContext {
  objects: string[];
  /** Active, UI-capable personas to generate tests for */
  personas: Persona[];
  /** Personas excluded (user not found, API-only, Integration license) */
  skippedPersonas: SkippedPersonaEntry[];
  /** Live setup per persona name */
  personaSetup: Record<string, PersonaSetup>;
  /** 1.1 Effective permissions per persona name */
  personaAccess: Record<string, EffectivePermissions>;
  /** 1.2 Per-persona object describe: describeAsPersona[personaName][objectName] */
  describeAsPersona: Record<string, Record<string, PersonaObjectDescribe>>;
  /** 1.3 Per-persona, object, recordTypeId layout metadata: key = `${persona}|${object}|${recordTypeId}` */
  layoutFields: Record<string, LayoutMetadata>;
  /** 1.4 Installed managed package namespaces */
  namespaces: string[];
  /** 1.5 Licensed namespaces per persona name */
  licensedNamespaces: Record<string, string[]>;
  /** 1.7 Resolved labels from TabDefinition and describe */
  labels: {
    tabs: Record<string, TabLabelInfo>;
    fields: Record<string, Record<string, string>>;
    recordTypes: Record<string, Record<string, string>>;
  };
  /** 1.8 Field check limits */
  limits: {
    maxFields: number;
  };
  /** 3.3 UI API picklist values keyed by `${persona}|${object}|${recordTypeId}` */
  picklistsByPersonaRt: Record<string, Record<string, UiApiPicklistField>>;
  /** 3.6 Merged effective tab visibility: effectiveTabVisibility[personaName][tabName] */
  effectiveTabVisibility: Record<string, Record<string, 'Available' | 'Hidden'>>;
  /** Configured custom tab API names to include in tab scope */
  customTabs: string[];
  /** 3.9 Primary compact layout field API names keyed by `${object}|${recordTypeId}` or object */
  compactLayouts: Record<string, string[]>;
  /** 3.10 OWD & real UserRecordAccess samples per object */
  sharing: Record<string, ObjectSharingContext>;
  /** Role hierarchy (for summary reporting only) */
  roles: RoleInfo[];
  /** Active validation rules per object */
  validationRules: ValidationRuleInfo[];
  /** Objects flagged as Dynamic Forms (from FlexiPage parser or qa.config.json) */
  dynamicFormsObjects: string[];
  /** Parsed Tooling API FlexiPage Dynamic Forms metadata per object (Gap #2) */
  dynamicFormsLayouts?: Record<string, DynamicFormsPageInfo>;
  /** Configurable expected error fragment for invalid email edge test (3.11) */
  invalidEmailErrorPattern: string;
  /** Non-mutating date stamp for generated file headers (injectable in unit tests for determinism) */
  generatedDate?: string;
}

export interface GeneratedTestMeta {
  id: string;
  title: string;
  persona: string;
  objectName: string;
  type: string;
  tags: string[];
  soft?: boolean;
}

export interface GeneratedSuite {
  fileName: string;
  objectName: string;
  type: string;
  tests: GeneratedTestMeta[];
  skippedByLicense: LicenseSkipEntry[];
  truncatedFields: Array<{ persona: string; objectName: string; kept: number; omitted: string[] }>;
  notes: string[];
  content: string;
}

// ═══════════════════════════════════════════════════════════
// Pure Helper Functions (Unit-Testable Without Network)
// ═══════════════════════════════════════════════════════════

export function layoutKey(personaName: string, objectName: string, recordTypeId = 'master'): string {
  return `${personaName}|${objectName}|${recordTypeId}`;
}

export function slugifyPersona(name: string): string {
  return (
    name
      .trim()
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-|-$/g, '') || 'persona'
  );
}

/** Stable deterministic test ID: `BL-<Object>-<TYPE>-<persona-slug>-<nnn>` */
export function buildStableTestId(
  objectName: string,
  typeCode: string,
  personaName: string,
  index: number,
): string {
  const num = String(index).padStart(3, '0');
  return `BL-${objectName}-${typeCode.toUpperCase()}-${slugifyPersona(personaName)}-${num}`;
}

/** Escape a string for single-quoted TypeScript literals inside generated `.spec.ts`. */
export function tsQuote(value: string): string {
  return `'${value.replace(/\\/g, '\\\\').replace(/'/g, "\\'").replace(/\r/g, '\\r').replace(/\n/g, '\\n')}'`;
}

const API_ONLY_LICENSE_PATTERNS = [/integration/i, /api\s*only/i, /analytics\s+cloud\s+integration/i];

export function isApiOnlyUser(setup: Pick<PersonaSetup, 'permissionsApiUserOnly' | 'userLicenseName'>): boolean {
  if (setup.permissionsApiUserOnly) return true;
  const lic = setup.userLicenseName || '';
  return API_ONLY_LICENSE_PATTERNS.some((re) => re.test(lic));
}

/**
 * 1.6 Filter personas to UI-capable users. Warns and records every removed persona.
 */
export function filterUiCapablePersonas(
  personas: readonly Persona[],
  setupsByPersona: Record<string, PersonaSetup | null | undefined>,
  warn: (msg: string) => void = console.warn,
): { uiCapable: Persona[]; skipped: SkippedPersonaEntry[] } {
  const uiCapable: Persona[] = [];
  const skipped: SkippedPersonaEntry[] = [];

  for (const p of personas) {
    const setup = setupsByPersona[p.name];
    if (!setup) {
      const reason = `user "${p.username}" not found in org`;
      warn(`Warning: skipping persona "${p.name}" — ${reason}.`);
      skipped.push({ personaName: p.name, reason });
      continue;
    }
    if (isApiOnlyUser(setup)) {
      const reason = setup.permissionsApiUserOnly
        ? 'Profile.PermissionsApiUserOnly = true'
        : `non-UI user licence "${setup.userLicenseName}"`;
      warn(`Warning: removing persona "${p.name}" from UI tests — ${reason}.`);
      skipped.push({ personaName: p.name, reason });
      continue;
    }
    uiCapable.push(p);
  }

  return { uiCapable, skipped };
}

/**
 * 1.4 / 1.5 Check if a component (object, field, or tab API name) is testable for a persona.
 */
export function isComponentTestableForPersona(
  apiName: string,
  personaName: string,
  installedNamespaces: readonly string[],
  licensedNamespaces: Record<string, readonly string[]>,
): { testable: boolean; skipEntry?: LicenseSkipEntry } {
  const ns = namespaceFromApiName(apiName, installedNamespaces);
  if (!ns) return { testable: true };
  const held = licensedNamespaces[personaName] || [];
  if (held.includes(ns)) return { testable: true };
  return {
    testable: false,
    skipEntry: {
      personaName,
      component: apiName,
      namespace: ns,
      message: `skipped: no package licence for ${ns}`,
    },
  };
}

/**
 * 1.8 Prioritize positive field checks up to `maxFields`:
 * 1. Required fields (`!nillable && createable && type !== 'boolean' && !autoNumber`)
 * 2. Fields on the layout's first section
 * 3. Custom fields (`__c`)
 * 4. Remaining fields alphabetically by label
 */
export function prioritizeLayoutFields(
  fields: readonly PersonaFieldDescribe[],
  firstSectionApiNames: readonly string[],
  maxFields: number,
): { selected: PersonaFieldDescribe[]; truncated: PersonaFieldDescribe[] } {
  const firstSet = new Set(firstSectionApiNames.map((n) => n.toLowerCase()));

  const rank = (f: PersonaFieldDescribe): number => {
    const isRequired = !f.nillable && f.createable && f.type !== 'boolean' && !f.autoNumber;
    if (isRequired) return 0;
    if (firstSet.has(f.name.toLowerCase())) return 1;
    if (f.name.endsWith('__c')) return 2;
    return 3;
  };

  const sorted = [...fields].sort((a, b) => {
    const ra = rank(a);
    const rb = rank(b);
    if (ra !== rb) return ra - rb;
    return (a.label || a.name).localeCompare(b.label || b.name);
  });

  const cap = Math.max(0, maxFields);
  return {
    selected: sorted.slice(0, cap),
    truncated: sorted.slice(cap),
  };
}

/**
 * Decode a Salesforce dependent picklist `validFor` base64 bitmap (MSB-first within each byte).
 * Returns true if the dependent value is valid for the given 0-based `controllerIndex`.
 */
export function decodePicklistValidFor(validForBase64: string | null | undefined, controllerIndex: number): boolean {
  if (!validForBase64 || controllerIndex < 0) return false;
  const buf = Buffer.from(validForBase64, 'base64');
  const byteIndex = Math.floor(controllerIndex / 8);
  if (byteIndex >= buf.length) return false;
  const bitMask = 1 << (7 - (controllerIndex % 8));
  return (buf[byteIndex] & bitMask) !== 0;
}

/**
 * Check whether a UI API picklist value item is valid for `controllerIndex`, supporting both
 * UI API numeric `validFor: number[]` and describe base64 `validForBase64`.
 */
export function isDependentPicklistValueValid(item: UiApiPicklistValueItem, controllerIndex: number): boolean {
  if (Array.isArray(item.validFor)) {
    return item.validFor.includes(controllerIndex);
  }
  if (item.validForBase64) {
    return decodePicklistValidFor(item.validForBase64, controllerIndex);
  }
  return false;
}

/**
 * 3.6 Merge profile `tabVisibilities` with `PermissionSetTabSetting` rows.
 * Profile `DefaultOn`/`DefaultOff` = Available, `Hidden` = Hidden.
 * Permission set `Visible`/`Available` grants access. Any grant wins.
 */
export function mergeEffectiveTabVisibilities(
  profileTabs: readonly Pick<TabVisibility, 'Name' | 'Visibility'>[],
  psTabs: readonly Pick<PermissionSetTabSettingRow, 'Name' | 'Visibility'>[],
): Record<string, 'Available' | 'Hidden'> {
  const result: Record<string, 'Available' | 'Hidden'> = {};

  for (const t of profileTabs) {
    if (!t.Name) continue;
    const isAvail = t.Visibility === 'DefaultOn' || t.Visibility === 'DefaultOff';
    if (isAvail) {
      result[t.Name] = 'Available';
    } else if (!(t.Name in result)) {
      result[t.Name] = 'Hidden';
    }
  }

  for (const pst of psTabs) {
    if (!pst.Name) continue;
    const grants = pst.Visibility === 'Visible' || pst.Visibility === 'Available';
    if (grants) {
      result[pst.Name] = 'Available';
    } else if (!(pst.Name in result)) {
      result[pst.Name] = 'Hidden';
    }
  }

  return result;
}

/**
 * 3.8 Extract a deterministic literal default value from describe metadata.
 * Uses `defaultValue` when present, or a plain literal `defaultValueFormula` (quoted string,
 * number, or boolean). Returns `undefined` for dynamic formula expressions (e.g. `TODAY()`).
 */
export function extractPlainLiteralDefault(
  field: Pick<PersonaFieldDescribe, 'defaultValue' | 'defaultValueFormula' | 'type' | 'picklistValues'>,
): string | boolean | undefined {
  if (field.defaultValue !== undefined && field.defaultValue !== null && field.defaultValue !== '') {
    if (typeof field.defaultValue === 'boolean') return field.defaultValue;
    return String(field.defaultValue);
  }

  if ((field.type === 'picklist' || field.type === 'multipicklist') && field.picklistValues) {
    const def = field.picklistValues.find((pv) => pv.active && pv.defaultValue);
    if (def) return def.label || def.value;
  }

  const formula = field.defaultValueFormula?.trim();
  if (!formula) return undefined;

  if (/^"[^"]*"$/.test(formula) || /^'[^']*'$/.test(formula)) {
    return formula.slice(1, -1);
  }
  if (/^-?\d+(?:\.\d+)?$/.test(formula)) {
    return formula;
  }
  if (/^(true|false)$/i.test(formula)) {
    return formula.toLowerCase() === 'true';
  }

  return undefined;
}

export function getObjectPermissionForPersona(
  ctx: BaselineContext,
  personaName: string,
  objectName: string,
): EffectiveObjectPermission | undefined {
  return ctx.personaAccess[personaName]?.objectAccess.find((o) => o.SobjectType === objectName);
}

export function getFieldPermissionForPersona(
  ctx: BaselineContext,
  personaName: string,
  objectName: string,
  fieldApiName: string,
): EffectiveFieldPermission | undefined {
  const full = fieldApiName.includes('.') ? fieldApiName : `${objectName}.${fieldApiName}`;
  return ctx.personaAccess[personaName]?.fieldAccess.find(
    (f) => f.SobjectType === objectName && (f.Field === full || f.Field === fieldApiName),
  );
}

export function getFirstCreateablePersona(objectName: string, ctx: BaselineContext): Persona | undefined {
  for (const p of ctx.personas) {
    const objPerm = getObjectPermissionForPersona(ctx, p.name, objectName);
    const desc = ctx.describeAsPersona[p.name]?.[objectName];
    if (objPerm?.PermissionsCreate || desc?.createable) {
      return p;
    }
  }
  return undefined;
}

/**
 * 1.2 Cross-check `describeAsPersona` against `personaAccess` (1.1) and return disagreement notices.
 */
export function crossCheckDescribeVsEffective(
  personaName: string,
  objectName: string,
  describe: PersonaObjectDescribe,
  effective: EffectivePermissions | undefined,
): string[] {
  const disagreements: string[] = [];
  if (!effective) return disagreements;

  const objPerm = effective.objectAccess.find((o) => o.SobjectType === objectName);
  if (objPerm && objPerm.PermissionsCreate !== describe.createable) {
    disagreements.push(
      `[cross-check] ${personaName}/${objectName}: describe.createable=${describe.createable} vs personaAccess.PermissionsCreate=${objPerm.PermissionsCreate}`,
    );
  }

  const descByName = new Map(describe.fields.map((f) => [f.name, f]));
  for (const fp of effective.fieldAccess) {
    if (fp.SobjectType !== objectName) continue;
    const fieldName = fp.Field.includes('.') ? fp.Field.split('.').pop()! : fp.Field;
    const descField = descByName.get(fieldName);
    if (fp.PermissionsRead && !descField) {
      disagreements.push(
        `[cross-check] ${personaName}/${objectName}.${fieldName}: personaAccess.Read=true but absent from describe()`,
      );
    } else if (
      descField &&
      fp.PermissionsEdit &&
      !descField.updateable &&
      descField.createable &&
      !descField.autoNumber &&
      !descField.calculated &&
      descField.type !== 'address' &&
      descField.type !== 'location'
    ) {
      disagreements.push(
        `[cross-check] ${personaName}/${objectName}.${fieldName}: personaAccess.Edit=true but describe.updateable=false`,
      );
    }
  }

  return disagreements;
}

/** Resolve primary field label from context label map or persona describe — never guesses from API name. */
export function resolveFieldLabel(
  ctx: BaselineContext,
  objectName: string,
  fieldApiName: string,
  personaName?: string,
): string | undefined {
  if (personaName) {
    const f = ctx.describeAsPersona[personaName]?.[objectName]?.fields.find((x) => x.name === fieldApiName);
    if (f?.label) return f.label;
  }
  return ctx.labels.fields[objectName]?.[fieldApiName];
}

// ═══════════════════════════════════════════════════════════
// Live Org Context Builder (Network / API Calls Isolated Here)
// ═══════════════════════════════════════════════════════════

export interface BuildBaselineContextOptions {
  metadata: OrgMetadata;
  objects: string[];
  personas?: Persona[];
  maxFields?: number;
  refresh?: boolean;
  customTabs?: string[];
  dynamicFormsObjects?: string[];
  invalidEmailErrorPattern?: string;
}

function apiVersionPath(conn: Connection): string {
  const ver = (conn as any).version || '62.0';
  return `/services/data/v${ver}`;
}

function decodeHtmlEntities(text: string): string {
  return text
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'");
}

async function fetchUiApiLayout(
  conn: Connection,
  objectName: string,
  recordTypeId?: string,
): Promise<LayoutMetadata | null> {
  const validObj = validateApiName(objectName);
  const rtParam = recordTypeId && recordTypeId !== 'master' ? `recordTypeId=${encodeURIComponent(recordTypeId)}&` : '';
  const url = `${apiVersionPath(conn)}/ui-api/layout/${validObj}?${rtParam}layoutType=Full&mode=View`;

  try {
    const res = (await conn.request(url)) as any;
    const fieldSet = new Set<string>();
    const firstSectionSet = new Set<string>();
    const fieldLabelsByApiName: Record<string, string> = {};
    const sections = Array.isArray(res?.sections) ? res.sections : [];

    sections.forEach((sec: any, secIdx: number) => {
      const rows = Array.isArray(sec?.layoutRows) ? sec.layoutRows : [];
      for (const row of rows) {
        const items = Array.isArray(row?.layoutItems) ? row.layoutItems : [];
        for (const item of items) {
          const itemLabel = typeof item?.label === 'string' && item.label.trim() ? item.label.trim() : undefined;
          const comps = Array.isArray(item?.layoutComponents) ? item.layoutComponents : [];
          for (const comp of comps) {
            const apiName = comp?.apiName;
            if (typeof apiName === 'string' && apiName) {
              fieldSet.add(apiName);
              if (secIdx === 0) firstSectionSet.add(apiName);
              if (itemLabel && comps.length === 1) {
                fieldLabelsByApiName[apiName] = itemLabel;
              } else if (itemLabel && (apiName === 'CreatedById' || apiName === 'LastModifiedById')) {
                fieldLabelsByApiName[apiName] = itemLabel;
              }
            }
          }
        }
      }
    });

    const relatedLists: Array<{ label: string; childSObject?: string }> = [];
    const rlArray = Array.isArray(res?.relatedLists) ? res.relatedLists : [];
    for (const rl of rlArray) {
      if (rl?.label) {
        relatedLists.push({
          label: decodeHtmlEntities(String(rl.label)),
          childSObject: rl.objectApiName || undefined,
        });
      }
    }

    // /ui-api/layout/{object} returns sections only; fetch related lists from /ui-api/related-list-info/{object}
    if (relatedLists.length === 0) {
      try {
        const rlUrl =
          recordTypeId && recordTypeId !== 'master'
            ? `${apiVersionPath(conn)}/ui-api/related-list-info/${validObj}?recordTypeId=${encodeURIComponent(recordTypeId)}`
            : `${apiVersionPath(conn)}/ui-api/related-list-info/${validObj}`;
        const rlRes = (await conn.request(rlUrl)) as any;
        for (const rl of Array.isArray(rlRes?.relatedLists) ? rlRes.relatedLists : []) {
          if (rl?.label) {
            relatedLists.push({
              label: decodeHtmlEntities(String(rl.label)),
              childSObject: rl.objectApiName || undefined,
            });
          }
        }
      } catch {
        // Object may have no related lists exposed via UI API
      }
    }

    const quickActions: string[] = [];
    const bls = res?.buttonLayoutSection;
    if (bls && Array.isArray(bls.detailButtons)) {
      for (const btn of bls.detailButtons) {
        if (btn?.label) quickActions.push(String(btn.label));
      }
    }

    return {
      objectApiName: validObj,
      recordTypeId: recordTypeId || 'master',
      fieldApiNames: [...fieldSet],
      firstSectionFieldApiNames: [...firstSectionSet],
      fieldLabelsByApiName,
      relatedLists,
      quickActions: [...new Set(quickActions)],
    };
  } catch (err) {
    console.warn(`Could not fetch UI API layout for ${validObj} (rt=${recordTypeId || 'default'}): ${err}`);
    return null;
  }
}

async function fetchUiApiPicklistValues(
  conn: Connection,
  objectName: string,
  recordTypeId: string,
): Promise<Record<string, UiApiPicklistField>> {
  const validObj = validateApiName(objectName);
  const validRt = validateSalesforceId(recordTypeId);
  const url = `${apiVersionPath(conn)}/ui-api/object-info/${validObj}/picklist-values/${validRt}`;

  try {
    const res = (await conn.request(url)) as any;
    const byField = res?.picklistFieldValues || {};
    const out: Record<string, UiApiPicklistField> = {};
    for (const [fieldApiName, info] of Object.entries<any>(byField)) {
      out[fieldApiName] = {
        fieldApiName,
        values: Array.isArray(info?.values)
          ? info.values.map((v: any) => ({
              label: String(v.label ?? v.value),
              value: String(v.value),
              validFor: Array.isArray(v.validFor) ? v.validFor : undefined,
            }))
          : [],
        controllerValues: info?.controllerValues && typeof info.controllerValues === 'object'
          ? info.controllerValues
          : {},
        defaultValue: info?.defaultValue
          ? { label: String(info.defaultValue.label ?? info.defaultValue.value), value: String(info.defaultValue.value) }
          : null,
      };
    }
    return out;
  } catch (err) {
    console.warn(`Could not fetch UI API picklist values for ${validObj} (rt=${validRt}): ${err}`);
    return {};
  }
}

async function fetchPrimaryCompactLayout(conn: Connection, objectName: string): Promise<string[]> {
  const validObj = validateApiName(objectName);
  const url = `${apiVersionPath(conn)}/sobjects/${validObj}/describe/compactLayouts/primary`;
  try {
    const res = (await conn.request(url)) as any;
    const items = Array.isArray(res?.fieldItems) ? res.fieldItems : [];
    const fields: string[] = [];
    // Index 0 of a Salesforce compact layout renders as the primary record header title without a field label.
    // Lightning Highlights Panel displays up to 4 secondary items by default on record pages.
    for (const item of items.slice(1, 5)) {
      const comps = Array.isArray(item?.layoutComponents) ? item.layoutComponents : [];
      const firstComp = comps[0];
      if (firstComp?.details?.compoundFieldName) {
        fields.push(String(firstComp.details.compoundFieldName));
      } else if (firstComp?.value) {
        fields.push(String(firstComp.value));
      } else if (item?.label) {
        fields.push(String(item.label));
      }
    }
    return [...new Set(fields)];
  } catch (err) {
    console.warn(`Could not fetch primary compact layout for ${validObj}: ${err}`);
    return [];
  }
}

async function fetchTabDefinitions(conn: Connection): Promise<Record<string, TabLabelInfo>> {
  const out: Record<string, TabLabelInfo> = {};
  try {
    const res = await conn.query<{ Name: string; Label: string; SobjectName?: string | null }>(
      `SELECT Name, Label, SobjectName FROM TabDefinition`,
    );
    for (const r of res.records) {
      if (r.Name) {
        out[r.Name] = { name: r.Name, label: r.Label || r.Name, sobjectName: r.SobjectName ?? null };
      }
    }
  } catch (err) {
    console.warn(`Could not query TabDefinition: ${err}`);
  }
  return out;
}

async function sampleSharingContext(
  adminConn: Connection,
  objectName: string,
  owd: OrgWideDefaultInfo | undefined,
  personas: readonly Persona[],
  personaSetup: Record<string, PersonaSetup>,
): Promise<ObjectSharingContext> {
  const internalSharingModel = owd?.InternalSharingModel || 'Private';
  const externalSharingModel = owd?.ExternalSharingModel || 'Private';

  const isInternalPublic =
    internalSharingModel === 'ReadWrite' ||
    internalSharingModel === 'Read' ||
    internalSharingModel === 'ReadWriteTransfer' ||
    internalSharingModel === 'FullAccess';

  if (isInternalPublic) {
    return {
      objectApiName: objectName,
      internalSharingModel,
      externalSharingModel,
      sampledRecords: [],
      accessByPersona: {},
    };
  }

  const validObj = validateApiName(objectName);
  const sampledRecords: SharingSampleRecord[] = [];
  try {
    const rows = await adminConn.query<{ Id: string; Owner?: { UserRole?: { Name?: string } | null } | null }>(
      `SELECT Id, Owner.UserRole.Name FROM ${validObj} ORDER BY CreatedDate DESC LIMIT 50`,
    );
    const seenRoles = new Set<string>();
    const preferred: Array<{ id: string; role: string | null }> = [];
    const fallback: Array<{ id: string; role: string | null }> = [];

    for (const r of rows.records) {
      const role = r.Owner?.UserRole?.Name ?? null;
      if (role && !seenRoles.has(role)) {
        seenRoles.add(role);
        preferred.push({ id: r.Id, role });
      } else {
        fallback.push({ id: r.Id, role });
      }
    }

    const picked = [...preferred, ...fallback].slice(0, 5);
    picked.forEach((rec, idx) => {
      sampledRecords.push({
        id: rec.id,
        varName: `SAMPLE_${validObj.toUpperCase()}_${idx + 1}`,
        ownerRoleName: rec.role,
      });
    });
  } catch (err) {
    console.warn(`Could not sample records for sharing on ${validObj}: ${err}`);
  }

  const accessByPersona: Record<string, Record<string, { hasRead: boolean; hasEdit: boolean }>> = {};
  if (sampledRecords.length > 0) {
    const recIds = sampledRecords.map((r) => r.id).slice(0, 200);
    const idInList = soqlInList(recIds, 'id');

    for (const p of personas) {
      const setup = personaSetup[p.name];
      if (!setup) continue;
      try {
        const uid = validateSalesforceId(setup.userId);
        const ura = await adminConn.query<{
          RecordId: string;
          HasReadAccess: boolean;
          HasEditAccess: boolean;
        }>(
          `SELECT RecordId, HasReadAccess, HasEditAccess FROM UserRecordAccess WHERE UserId = '${uid}' AND RecordId IN (${idInList})`,
        );
        accessByPersona[p.name] = {};
        for (const row of ura.records) {
          accessByPersona[p.name][row.RecordId] = {
            hasRead: Boolean(row.HasReadAccess),
            hasEdit: Boolean(row.HasEditAccess),
          };
        }
      } catch (err) {
        console.warn(`Could not query UserRecordAccess for ${p.name} on ${validObj}: ${err}`);
      }
    }
  }

  return {
    objectApiName: objectName,
    internalSharingModel,
    externalSharingModel,
    sampledRecords,
    accessByPersona,
  };
}

/**
 * Build the complete shared BaselineContext once against the live org before running pure generators.
 */
export async function buildBaselineContext(
  options: BuildBaselineContextOptions,
): Promise<BaselineContext> {
  const qaCfg = getQaConfig();
  const adminConn = await getAdminConnection();
  const allPersonas = options.personas ?? loadPersonas();
  const validatedObjects = options.objects.map((o) => validateApiName(o));

  // Query setups for every configured persona
  const rawSetups: Record<string, PersonaSetup | null> = {};
  for (const p of allPersonas) {
    rawSetups[p.name] = await queryPersonaSetup(adminConn, p.username);
  }

  // 1.6 Filter UI-capable personas
  const { uiCapable: personas, skipped: skippedPersonas } = filterUiCapablePersonas(
    allPersonas,
    rawSetups,
  );

  const personaSetup: Record<string, PersonaSetup> = {};
  for (const p of personas) {
    if (rawSetups[p.name]) personaSetup[p.name] = rawSetups[p.name]!;
  }

  // 1.4 & 1.5 Installed namespaces and per-persona package licences
  const registry = await loadRegistryForGenerators(adminConn);
  const namespaces = registry.namespaces;
  const licensedMap = await buildLicensedNamespacesByPersona(adminConn, personas, registry);
  const licensedNamespaces: Record<string, string[]> = {};
  for (const [pName, set] of licensedMap.entries()) {
    licensedNamespaces[pName] = [...set].sort();
  }

  // 1.1 Effective permissions per persona + 3.6 merged tab visibilities
  const personaAccess: Record<string, EffectivePermissions> = {};
  const effectiveTabVisibility: Record<string, Record<string, 'Available' | 'Hidden'>> = {};
  for (const p of personas) {
    const setup = personaSetup[p.name];
    const eff = await queryEffectivePermissions(adminConn, p, { refresh: options.refresh, setup });
    if (eff) personaAccess[p.name] = eff;

    const { assignedPermissionSetIds } = await getEffectiveParentPermissionSetIds(
      adminConn,
      setup.userId,
      setup.profileId,
    );
    const psTabs = await queryPermissionSetTabSettings(adminConn, assignedPermissionSetIds);
    const profileTabs = options.metadata.tabVisibilities.filter((t) => t.Profile === setup.profileName);
    effectiveTabVisibility[p.name] = mergeEffectiveTabVisibilities(profileTabs, psTabs);
  }

  // 1.7 Tab labels from TabDefinition
  const tabLabels = await fetchTabDefinitions(adminConn);
  const fieldLabels: Record<string, Record<string, string>> = {};
  const recordTypeLabels: Record<string, Record<string, string>> = {};

  // 1.2 describeAsPersona, 1.3 layoutFields, 3.3 picklistsByPersonaRt
  const describeAsPersona: Record<string, Record<string, PersonaObjectDescribe>> = {};
  const layoutFields: Record<string, LayoutMetadata> = {};
  const picklistsByPersonaRt: Record<string, Record<string, UiApiPicklistField>> = {};

  for (const p of personas) {
    describeAsPersona[p.name] = {};
    let pConn: Connection;
    try {
      pConn = await getConnection(p);
    } catch (err) {
      console.warn(`Warning: could not authenticate as persona "${p.name}" for describe/UI API: ${err}`);
      continue;
    }

    for (const obj of validatedObjects) {
      const check = isComponentTestableForPersona(obj, p.name, namespaces, licensedNamespaces);
      if (!check.testable) continue;

      try {
        const d = (await pConn.sobject(obj).describe()) as any;
        const fields: PersonaFieldDescribe[] = (d.fields || []).map((f: any) => ({
          name: f.name,
          label: f.label || f.name,
          type: f.type,
          updateable: Boolean(f.updateable),
          createable: Boolean(f.createable),
          nillable: Boolean(f.nillable),
          autoNumber: Boolean(f.autoNumber),
          calculated: Boolean(f.calculated),
          defaultedOnCreate: Boolean(f.defaultedOnCreate),
          defaultValue: f.defaultValue,
          defaultValueFormula: f.defaultValueFormula ?? null,
          inlineHelpText: f.inlineHelpText ?? null,
          length: typeof f.length === 'number' ? f.length : undefined,
          controllerName: f.controllerName ?? null,
          compoundFieldName: f.compoundFieldName ?? null,
          picklistValues: Array.isArray(f.picklistValues)
            ? f.picklistValues.map((pv: any) => ({
                label: pv.label || pv.value,
                value: pv.value,
                active: Boolean(pv.active),
                defaultValue: Boolean(pv.defaultValue),
                validFor: pv.validFor ?? null,
              }))
            : undefined,
        }));

        const recordTypeInfos: PersonaRecordTypeDescribe[] = (d.recordTypeInfos || []).map((rt: any) => ({
          recordTypeId: rt.recordTypeId,
          name: rt.name,
          developerName: rt.developerName || rt.name,
          available: Boolean(rt.available),
          defaultRecordTypeMapping: Boolean(rt.defaultRecordTypeMapping),
          master: Boolean(rt.master),
          active: rt.active !== false,
        }));

        const personaDesc: PersonaObjectDescribe = {
          name: d.name || obj,
          label: d.label || obj,
          createable: Boolean(d.createable),
          queryable: Boolean(d.queryable),
          updateable: Boolean(d.updateable),
          deletable: Boolean(d.deletable),
          fields,
          recordTypeInfos,
        };

        describeAsPersona[p.name][obj] = personaDesc;

        // Populate 1.7 label maps
        if (!fieldLabels[obj]) fieldLabels[obj] = {};
        for (const f of fields) {
          fieldLabels[obj][f.name] = f.label;
        }
        if (!recordTypeLabels[obj]) recordTypeLabels[obj] = {};
        for (const rt of recordTypeInfos) {
          recordTypeLabels[obj][rt.recordTypeId] = rt.name;
          recordTypeLabels[obj][rt.developerName] = rt.name;
        }

        // Cross-check 1.2 against 1.1
        const disagreements = crossCheckDescribeVsEffective(p.name, obj, personaDesc, personaAccess[p.name]);
        for (const msg of disagreements) console.warn(msg);

        // Determine record types to query UI API layout & picklist values for
        const nonMasterAvailable = recordTypeInfos.filter((rt) => rt.available && !rt.master);
        const targetRts =
          nonMasterAvailable.length > 0
            ? nonMasterAvailable.map((rt) => rt.recordTypeId)
            : [recordTypeInfos.find((rt) => rt.master)?.recordTypeId || 'master'];

        for (const rtId of targetRts) {
          const layout = await fetchUiApiLayout(pConn, obj, rtId);
          if (layout) {
            layoutFields[layoutKey(p.name, obj, rtId)] = layout;
            // Also index under 'master' if it's the first/default layout
            if (!layoutFields[layoutKey(p.name, obj, 'master')]) {
              layoutFields[layoutKey(p.name, obj, 'master')] = layout;
            }
            // Apply UI API layout label overrides (e.g. AssistantName renders as "Assistant" in Lightning)
            if (layout.fieldLabelsByApiName) {
              for (const f of personaDesc.fields) {
                const uiLabel = layout.fieldLabelsByApiName[f.name];
                if (uiLabel) {
                  f.label = uiLabel;
                  fieldLabels[obj][f.name] = uiLabel;
                }
              }
            }
          }

          if (rtId !== 'master') {
            const plValues = await fetchUiApiPicklistValues(pConn, obj, rtId);
            if (Object.keys(plValues).length > 0) {
              picklistsByPersonaRt[layoutKey(p.name, obj, rtId)] = plValues;
            }
          }
        }
      } catch (err) {
        console.warn(`Could not describe ${obj} as persona "${p.name}": ${err}`);
      }
    }
  }

  // 3.9 Compact layouts per object
  const compactLayouts: Record<string, string[]> = {};
  for (const obj of validatedObjects) {
    compactLayouts[obj] = await fetchPrimaryCompactLayout(adminConn, obj);
  }

  // 3.10 OWD & UserRecordAccess sharing context per object
  const sharing: Record<string, ObjectSharingContext> = {};
  for (const obj of validatedObjects) {
    const owd = options.metadata.orgWideDefaults.find((o) => o.QualifiedApiName === obj);
    sharing[obj] = await sampleSharingContext(adminConn, obj, owd, personas, personaSetup);
  }

  // Gap #2: Direct Tooling API FlexiPage Dynamic Forms scan
  const dynamicFormsLayouts = await fetchDynamicFormsForObjects(adminConn, validatedObjects);
  const parsedDynamicObjects = Object.values(dynamicFormsLayouts)
    .filter((df) => df.isDynamicForms)
    .map((df) => df.objectApiName);
  const mergedDynamicFormsObjects = [
    ...new Set([...(options.dynamicFormsObjects ?? qaCfg.dynamicFormsObjects), ...parsedDynamicObjects]),
  ].sort();

  return {
    objects: validatedObjects,
    personas,
    skippedPersonas,
    personaSetup,
    personaAccess,
    describeAsPersona,
    layoutFields,
    namespaces,
    licensedNamespaces,
    labels: {
      tabs: tabLabels,
      fields: fieldLabels,
      recordTypes: recordTypeLabels,
    },
    limits: {
      maxFields: options.maxFields ?? qaCfg.maxFields,
    },
    picklistsByPersonaRt,
    effectiveTabVisibility,
    customTabs: options.customTabs ?? qaCfg.customTabs,
    compactLayouts,
    sharing,
    roles: options.metadata.roles,
    validationRules: options.metadata.validationRules,
    dynamicFormsObjects: mergedDynamicFormsObjects,
    dynamicFormsLayouts,
    invalidEmailErrorPattern: options.invalidEmailErrorPattern ?? qaCfg.invalidEmailErrorPattern,
  };
}
