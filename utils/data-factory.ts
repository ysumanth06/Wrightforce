import type { Connection } from 'jsforce';
import { assertNotReadOnly, registerCreatedRecord } from './test-data';
import { getQaConfig } from './qa-config';
import { validateApiName } from './soql';

export interface SmartRecordOptions {
  /** Extra fields (override defaults) */
  fields?: Record<string, unknown>;
  recordTypeId?: string;
  namePrefix?: string;
}

export interface DescribeFieldLike {
  name: string;
  type: string;
  label?: string;
  nillable: boolean;
  createable: boolean;
  defaultedOnCreate?: boolean;
  autoNumber?: boolean;
  length?: number;
  referenceTo?: string[];
  picklistValues?: Array<{ value: string; label?: string; active: boolean; defaultValue?: boolean }>;
}

export interface DescribeSObjectLike {
  name?: string;
  fields: DescribeFieldLike[];
}

let personAccountsEnabled: boolean | null = null;

export async function isPersonAccountEnabled(conn: Connection): Promise<boolean> {
  if (personAccountsEnabled !== null) return personAccountsEnabled;
  try {
    const d = await conn.sobject('Account').describe();
    const has = d.fields?.some((f: { name: string }) => f.name === 'IsPersonType') ?? false;
    personAccountsEnabled = has;
    return has;
  } catch {
    personAccountsEnabled = false;
    return false;
  }
}

/** Pick default active value (or first active value) for a picklist field. */
export function selectPicklistDefault(field: DescribeFieldLike): string | undefined {
  const values = field.picklistValues || [];
  const activeDefault = values.find((pv) => pv.active && pv.defaultValue);
  if (activeDefault) return activeDefault.value;
  const firstActive = values.find((pv) => pv.active);
  return firstActive?.value;
}

function futureDateIso(daysAhead: number): string {
  const d = new Date();
  d.setUTCDate(d.getUTCDate() + daysAhead);
  return d.toISOString().slice(0, 10);
}

export function defaultForField(
  field: DescribeFieldLike,
  prefix: string,
): unknown {
  if (!field.createable) return undefined;
  const label = field.label || field.name;
  const maxLen = typeof field.length === 'number' && field.length > 0 ? field.length : 200;

  switch (field.type) {
    case 'string':
    case 'textarea':
      return `${prefix}-${label}`.slice(0, Math.min(maxLen, 200));
    case 'url':
      return 'https://example.com';
    case 'email':
      return `${prefix.toLowerCase()}-test@example.com`;
    case 'phone':
      return '555-0100';
    case 'boolean':
      return false;
    case 'picklist':
    case 'multipicklist':
      return selectPicklistDefault(field);
    case 'percent':
      return 10;
    case 'currency':
    case 'double':
    case 'int':
      return 1;
    case 'date':
      // Use a future date (+30d) so Opportunity.CloseDate & future-date VRs pass cleanly
      return futureDateIso(30);
    case 'datetime':
      return new Date(Date.now() + 86_400_000).toISOString();
    default:
      return undefined;
  }
}

/**
 * Pure payload builder (fixture-testable without network) for all non-reference required fields.
 */
export function buildPayloadFromDescribe(
  describe: DescribeSObjectLike,
  objectApiName: string,
  options: SmartRecordOptions & { personAccount?: boolean } = {},
): { payload: Record<string, unknown>; requiredReferenceFields: DescribeFieldLike[] } {
  const prefix = options.namePrefix || process.env.QA_PREFIX || 'QA';
  const out: Record<string, unknown> = { ...(options.fields || {}) };
  const requiredReferenceFields: DescribeFieldLike[] = [];

  if (options.personAccount && objectApiName === 'Account' && !out['FirstName'] && !out['LastName']) {
    out['FirstName'] = `${prefix}`;
    out['LastName'] = `Test-${Date.now()}`;
  }

  for (const f of describe.fields || []) {
    if (!f.createable || f.autoNumber) continue;
    if (out[f.name] !== undefined) continue;

    if (f.name === 'RecordTypeId' && options.recordTypeId) {
      out[f.name] = options.recordTypeId;
      continue;
    }

    const strictlyRequired = !f.nillable && !f.defaultedOnCreate;
    if (!strictlyRequired) continue;

    if (f.type === 'reference') {
      if (f.name !== 'OwnerId' && Array.isArray(f.referenceTo) && f.referenceTo.length > 0) {
        requiredReferenceFields.push(f);
      }
      continue;
    }

    if (f.type === 'boolean') {
      out[f.name] = false;
      continue;
    }

    const d = defaultForField(f, prefix);
    if (d !== undefined) out[f.name] = d;
  }

  if (objectApiName !== 'Account' || !options.personAccount) {
    const createableFields = (describe.fields || []).filter((f) => f.createable && !f.autoNumber);
    const nameField =
      createableFields.find((f) => f.name === 'Name')?.name ||
      createableFields.find((f) => f.name === 'LastName')?.name ||
      createableFields.find((f) => f.name === 'Subject')?.name ||
      createableFields.find((f) => f.type === 'string' && f.name.endsWith('Name'))?.name;

    if (nameField && out[nameField] === undefined) {
      const fMeta = createableFields.find((f) => f.name === nameField);
      const maxLen = typeof fMeta?.length === 'number' && fMeta.length > 0 ? fMeta.length : 80;
      out[nameField] = `${prefix}-Smart ${objectApiName} ${Date.now()}`.slice(0, maxLen);
    }
  }

  return { payload: out, requiredReferenceFields };
}

async function resolveRequiredReferenceId(
  conn: Connection,
  field: DescribeFieldLike,
  prefix: string,
  depth: number,
  visited: Set<string>,
): Promise<string | undefined> {
  const candidates = (field.referenceTo || []).filter((t) => t !== 'User' && t !== 'Group');
  const targetObj = candidates[0] || field.referenceTo?.[0];
  if (!targetObj) return undefined;

  const validTarget = validateApiName(targetObj);

  // 1. Prefer reusing an existing parent record (fast, avoids unnecessary data creation)
  try {
    const existing = await conn.query<{ Id: string }>(`SELECT Id FROM ${validTarget} LIMIT 1`);
    if (existing.records[0]?.Id) {
      return existing.records[0].Id;
    }
  } catch {
    // Fall through to recursive seed creation
  }

  // 2. Recursively seed a parent record with cycle/depth guard
  if (depth >= 3 || visited.has(validTarget)) {
    return undefined;
  }

  const nextVisited = new Set(visited);
  nextVisited.add(validTarget);
  const created = await createSmartRecordInternal(
    conn,
    validTarget,
    { namePrefix: prefix },
    depth + 1,
    nextVisited,
  );
  registerCreatedRecord({
    id: created.id,
    objectType: validTarget,
    name: String((created.fields as any).Name || (created.fields as any).LastName || created.id),
  });
  return created.id;
}

/**
 * Build create payload with required fields (including required picklists and required
 * Master-Detail / Lookup references) filled from describe; caller fields win.
 */
export async function buildSmartCreatePayload(
  conn: Connection,
  objectApiName: string,
  options: SmartRecordOptions = {},
  _depth = 0,
  _visited: Set<string> = new Set([objectApiName]),
): Promise<Record<string, unknown>> {
  const validObj = validateApiName(objectApiName);
  const describe = (await conn.sobject(validObj).describe()) as unknown as DescribeSObjectLike;
  const prefix = options.namePrefix || process.env.QA_PREFIX || 'QA';
  const personAccount = validObj === 'Account' && (await isPersonAccountEnabled(conn));

  const configOverrides = getQaConfig().seedOverrides[validObj] || {};
  const mergedFields = { ...configOverrides, ...(options.fields || {}) };

  const { payload, requiredReferenceFields } = buildPayloadFromDescribe(describe, validObj, {
    ...options,
    fields: mergedFields,
    namePrefix: prefix,
    personAccount,
  });

  for (const refField of requiredReferenceFields) {
    const parentId = await resolveRequiredReferenceId(conn, refField, prefix, _depth, _visited);
    if (parentId) {
      payload[refField.name] = parentId;
    }
  }

  return payload;
}

async function createSmartRecordInternal(
  conn: Connection,
  objectApiName: string,
  options: SmartRecordOptions,
  depth: number,
  visited: Set<string>,
): Promise<{ id: string; fields: Record<string, unknown> }> {
  const validObj = validateApiName(objectApiName);
  assertNotReadOnly(`createSmartRecord("${validObj}")`);
  const fields = await buildSmartCreatePayload(conn, validObj, options, depth, visited);
  const result = await conn.sobject(validObj).create(fields);
  if (!result.success) {
    throw new Error(`createSmartRecord(${validObj}) failed: ${JSON.stringify((result as any).errors)}`);
  }
  return { id: result.id!, fields };
}

export async function createSmartRecord(
  conn: Connection,
  objectApiName: string,
  options: SmartRecordOptions = {},
): Promise<{ id: string; fields: Record<string, unknown> }> {
  return createSmartRecordInternal(conn, objectApiName, options, 0, new Set([objectApiName]));
}
