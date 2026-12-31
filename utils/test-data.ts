import * as fs from 'fs';
import * as path from 'path';
import type { Connection } from 'jsforce';
import { clearAllJwtConnections, getAdminConnection, isInvalidSessionError, loadPersonas } from './auth';
import { qaPrefix } from './sf-helpers';
import { quoteSoqlString, validateApiName, validateSalesforceId } from './soql';
import { isQaReadOnly } from './qa-config';
import { loadAllowlist } from './org-guard';

export interface CleanupScopeOptions {
  /** Override refusal to bulk-delete records with the default `QA` prefix on shared sandboxes or `--all`. */
  forceDefaultPrefix?: boolean;
  /** Require a non-default QA_PREFIX (used by destructive `--all` cleanup even if allowSharedSandbox is unset). */
  requireNonDefaultPrefix?: boolean;
  /** Skip `CreatedById IN (...)` scoping (unsafe in shared sandboxes). */
  allUsers?: boolean;
  /** Explicit creator IDs (primarily for deterministic testing or custom runners). */
  allowedCreatorIds?: string[];
  /** Override shared-sandbox check (defaults to allowlist.allowSharedSandbox / QA_SHARED_SANDBOX). */
  allowSharedSandbox?: boolean;
}

/** Single enforcement gate blocking data writes when `--read-only` / `QA_READ_ONLY=true` is active. */
export function assertNotReadOnly(operation: string): void {
  if (isQaReadOnly()) {
    throw new Error(
      `BLOCKED (read-only mode): ${operation} is disabled under --read-only.`,
    );
  }
}

export function buildCleanupNameField(objectType: string): string {
  if (objectType === 'Case') return 'Subject';
  if (objectType === 'Contact' || objectType === 'Lead') return 'LastName';
  return 'Name';
}

export function assertCleanupPrefixSafe(
  prefix: string,
  options: CleanupScopeOptions = {},
): void {
  const isShared =
    options.allowSharedSandbox ??
    (loadAllowlist().allowSharedSandbox || process.env.QA_SHARED_SANDBOX?.trim().toLowerCase() === 'true');
  if (prefix.trim().toUpperCase() === 'QA' && !options.forceDefaultPrefix && (options.requireNonDefaultPrefix || isShared)) {
    const scopeLabel = options.requireNonDefaultPrefix ? 'cleanup --all' : 'shared sandbox';
    throw new Error(
      `BLOCKED (${scopeLabel}): Refusing prefix cleanup with default QA_PREFIX="QA". ` +
        `Set a unique QA_PREFIX (e.g. QA_PREFIX=QA-TEAM) or pass --force-default-prefix.`,
    );
  }
}

export async function resolveAllowedCreatorIds(conn: Connection): Promise<string[]> {
  const ids = new Set<string>();
  const addIfValid = (raw: string | undefined) => {
    const trimmed = (raw || '').trim();
    if (!trimmed) return;
    try {
      ids.add(validateSalesforceId(trimmed));
    } catch {
      // ignore invalid IDs
    }
  };

  try {
    if (typeof conn.identity === 'function') {
      const ident = (await conn.identity()) as { user_id?: string };
      addIfValid(ident?.user_id);
    }
  } catch {
    // identity endpoint unavailable; fall back to configured personas
  }

  const personas = loadPersonas();
  const usernames: string[] = [];
  for (const p of personas) {
    addIfValid(p.userId);
    if (p.username?.trim()) usernames.push(p.username.trim());
  }

  if (usernames.length > 0) {
    const uniqueUsernames = [...new Set(usernames)];
    const inList = uniqueUsernames.map((u) => quoteSoqlString(u)).join(', ');
    try {
      const res = await conn.query<{ Id: string }>(
        `SELECT Id FROM User WHERE Username IN (${inList}) LIMIT 200`,
      );
      for (const r of res.records || []) addIfValid(r.Id);
    } catch {
      // ignore if User query is restricted
    }
  }

  return [...ids];
}

function buildCreatorFilterClause(creatorIds: readonly string[]): string {
  const safeIds = creatorIds.map((id) => quoteSoqlString(validateSalesforceId(id)));
  return ` AND CreatedById IN (${safeIds.join(', ')})`;
}

export interface TestRecord {
  id: string;
  objectType: string;
  name: string;
  createdAt?: string;
}

const MANIFEST_PATH = path.resolve(__dirname, '..', 'test-results', 'seeded-records.json');
const createdRecords: TestRecord[] = [];

function readManifest(): TestRecord[] {
  if (!fs.existsSync(MANIFEST_PATH)) return [];
  try {
    const parsed = JSON.parse(fs.readFileSync(MANIFEST_PATH, 'utf8'));
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function writeManifest(records: TestRecord[]): void {
  try {
    const dir = path.dirname(MANIFEST_PATH);
    if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(MANIFEST_PATH, JSON.stringify(records, null, 2));
  } catch {
    // non-fatal manifest write failure
  }
}

function appendToManifest(record: TestRecord): void {
  const existing = readManifest();
  if (!existing.some((r) => r.id === record.id)) {
    existing.push({ ...record, createdAt: record.createdAt || new Date().toISOString() });
    writeManifest(existing);
  }
}

function removeFromManifest(ids: Set<string>): void {
  const remaining = readManifest().filter((r) => !ids.has(r.id));
  writeManifest(remaining);
}

export async function createTestRecord(
  conn: Connection,
  objectType: string,
  fields: Record<string, any>,
  nameField = 'Name'
): Promise<TestRecord> {
  assertNotReadOnly(`createTestRecord("${objectType}")`);
  const prefix = qaPrefix();
  if (fields[nameField] && !fields[nameField].startsWith(prefix)) {
    fields[nameField] = `${prefix}-${fields[nameField]}`;
  }

  const result = await conn.sobject(objectType).create(fields);
  if (!result.success) {
    throw new Error(
      `Failed to create ${objectType}: ${JSON.stringify((result as any).errors)}`
    );
  }

  const record: TestRecord = {
    id: result.id!,
    objectType,
    name: fields[nameField] || result.id!,
  };
  createdRecords.push(record);
  appendToManifest(record);
  return record;
}

export async function createTestAccount(
  conn: Connection,
  overrides: Record<string, any> = {}
): Promise<TestRecord> {
  return createTestRecord(conn, 'Account', {
    Name: 'Test Account',
    ...overrides,
  });
}

export async function createTestContact(
  conn: Connection,
  accountId: string,
  overrides: Record<string, any> = {}
): Promise<TestRecord> {
  return createTestRecord(conn, 'Contact', {
    LastName: `${qaPrefix()}-Test Contact`,
    AccountId: accountId,
    ...overrides,
  }, 'LastName');
}

export async function createBulkTestRecords(
  conn: Connection,
  objectType: string,
  records: Record<string, any>[],
  nameField = 'Name'
): Promise<TestRecord[]> {
  assertNotReadOnly(`createBulkTestRecords("${objectType}")`);
  const prefix = qaPrefix();
  const prefixed = records.map((r) => {
    const rec = { ...r };
    if (rec[nameField] && !rec[nameField].startsWith(prefix)) {
      rec[nameField] = `${prefix}-${rec[nameField]}`;
    }
    return rec;
  });

  const results = await conn.sobject(objectType).create(prefixed);
  const resultArray = Array.isArray(results) ? results : [results];

  const created: TestRecord[] = [];
  for (let i = 0; i < resultArray.length; i++) {
    const res = resultArray[i];
    if (res.success) {
      const record: TestRecord = {
        id: res.id!,
        objectType,
        name: prefixed[i][nameField] || res.id!,
      };
      createdRecords.push(record);
      created.push(record);
    }
  }
  return created;
}

export async function cleanupTestRecords(conn?: Connection): Promise<number> {
  if (!conn) {
    conn = await getAdminConnection();
  }

  let deleted = 0;

  // Delete in reverse creation order so child records are removed before Master-Detail parents.
  const ordered = [...createdRecords].reverse();
  const deletedIds = new Set<string>();
  for (const rec of ordered) {
    try {
      await conn.sobject(rec.objectType).del(rec.id);
      deleted++;
      deletedIds.add(rec.id);
    } catch (err) {
      console.warn(`Warning: Could not delete ${rec.objectType} (${rec.id}): ${err}`);
    }
  }

  if (deletedIds.size > 0) removeFromManifest(deletedIds);
  createdRecords.length = 0;
  return deleted;
}

/** True only when Salesforce confirms the record no longer exists (safe to drop from manifest). */
export function isRecordAlreadyDeletedError(err: unknown): boolean {
  if (!err) return false;
  const rec = err as { errorCode?: string; name?: string; statusCode?: number; status?: number; message?: string };
  if (rec.statusCode === 404 || rec.status === 404) return true;
  const code = String(rec.errorCode || rec.name || '');
  const msg = err instanceof Error ? err.message : typeof err === 'string' ? err : rec.message || '';
  return /\b(ENTITY_IS_DELETED|NOT_FOUND|INVALID_ID_FIELD)\b/i.test(`${code} ${msg}`);
}

/**
 * Clean up any orphaned records tracked in `test-results/seeded-records.json`
 * (covers Auto-Number custom objects and Contact records that don't match `Name LIKE 'QA-%'`).
 * Only drops entries on delete success or confirmed already-deleted/not-found errors so
 * transient failures (`ENTITY_IS_LOCKED`, dependency errors, session expiry) are retained for retry.
 */
export async function cleanupManifestRecords(
  conn?: Connection,
  refreshConn?: () => Promise<Connection>,
): Promise<number> {
  const manifest = readManifest();
  if (manifest.length === 0) return 0;
  let activeConn = conn ?? (await getAdminConnection());
  let deleted = 0;
  let refreshedOnce = false;
  const removedIds = new Set<string>();

  for (const rec of [...manifest].reverse()) {
    try {
      await activeConn.sobject(rec.objectType).del(rec.id);
      deleted++;
      removedIds.add(rec.id);
    } catch (err) {
      if (isInvalidSessionError(err) && !refreshedOnce) {
        refreshedOnce = true;
        try {
          if (refreshConn) {
            activeConn = await refreshConn();
          } else {
            clearAllJwtConnections();
            activeConn = await getAdminConnection();
          }
          await activeConn.sobject(rec.objectType).del(rec.id);
          deleted++;
          removedIds.add(rec.id);
          continue;
        } catch (retryErr) {
          if (isRecordAlreadyDeletedError(retryErr)) {
            removedIds.add(rec.id);
          }
          continue;
        }
      }
      if (isRecordAlreadyDeletedError(err)) {
        // Record is already deleted/missing in Salesforce; safe to drop stale manifest entry
        removedIds.add(rec.id);
      }
      // Keep ENTITY_IS_LOCKED, dependency DELETE_FAILED, and session errors in manifest for later cleanup
    }
  }

  removeFromManifest(removedIds);
  const retainedCount = manifest.length - removedIds.size;
  if (retainedCount > 0) {
    console.warn(
      `[sf-qa-automation] ${retainedCount} record(s) kept in seeded-records.json (locked, dependent, or session error) — re-run qa:cleanup to retry.`,
    );
  }
  return deleted;
}

export async function cleanupByPrefix(
  conn?: Connection,
  objects?: string[],
  options: CleanupScopeOptions = {},
): Promise<number> {
  if (!conn) {
    conn = await getAdminConnection();
  }

  const prefix = qaPrefix();
  const defaultObjects = ['Account', 'Contact', 'Case', 'Opportunity', 'Lead'];
  const targetObjects = objects || defaultObjects;
  let deleted = await cleanupManifestRecords(conn);

  assertCleanupPrefixSafe(prefix, options);

  let creatorClause = '';
  if (!options.allUsers) {
    const creatorIds = options.allowedCreatorIds ?? (await resolveAllowedCreatorIds(conn));
    if (creatorIds.length === 0) {
      console.warn(
        '  Skipping prefix cleanup: could not resolve runner/persona CreatedById (pass --all-users to override).',
      );
      return deleted;
    }
    creatorClause = buildCreatorFilterClause(creatorIds);
  }

  for (const rawObjectType of targetObjects) {
    const objectType = validateApiName(rawObjectType);
    try {
      const ids = new Set<string>();
      const likePattern = quoteSoqlString(`${prefix}-%`);
      if (objectType === 'Account') {
        for (const clause of [`Name LIKE ${likePattern}`, `LastName LIKE ${likePattern}`]) {
          try {
            const result = await conn.query<{ Id: string }>(
              `SELECT Id FROM Account WHERE ${clause}${creatorClause} LIMIT 200`,
            );
            result.records.forEach((r) => ids.add(r.Id));
          } catch {
            // LastName only exists when Person Accounts are enabled
          }
        }
      } else {
        const nameField = buildCleanupNameField(objectType);
        const result = await conn.query<{ Id: string }>(
          `SELECT Id FROM ${objectType} WHERE ${nameField} LIKE ${likePattern}${creatorClause} LIMIT 200`,
        );
        result.records.forEach((r) => ids.add(r.Id));
      }

      if (ids.size > 0) {
        const idList = [...ids];
        await conn.sobject(objectType).del(idList);
        deleted += idList.length;
        console.log(`  Deleted ${idList.length} ${objectType} records`);
      }
    } catch (err) {
      console.warn(`  Could not clean ${objectType}: ${err}`);
    }
  }

  return deleted;
}

export async function cleanupOlderThan(
  days: number,
  conn?: Connection,
  objects?: string[],
  options: CleanupScopeOptions = {},
): Promise<number> {
  if (!conn) {
    conn = await getAdminConnection();
  }

  const prefix = qaPrefix();
  assertCleanupPrefixSafe(prefix, options);

  let creatorClause = '';
  if (!options.allUsers) {
    const creatorIds = options.allowedCreatorIds ?? (await resolveAllowedCreatorIds(conn));
    if (creatorIds.length === 0) {
      console.warn(
        '  Skipping age-based cleanup: could not resolve runner/persona CreatedById (pass --all-users to override).',
      );
      return 0;
    }
    creatorClause = buildCreatorFilterClause(creatorIds);
  }

  const cutoffDate = new Date();
  cutoffDate.setDate(cutoffDate.getDate() - days);
  const cutoff = cutoffDate.toISOString().split('T')[0];

  const defaultObjects = ['Account', 'Contact', 'Case', 'Opportunity', 'Lead'];
  const targetObjects = objects || defaultObjects;
  let deleted = 0;

  for (const rawObjectType of targetObjects) {
    const objectType = validateApiName(rawObjectType);
    try {
      const ids = new Set<string>();
      const likePattern = quoteSoqlString(`${prefix}-%`);
      if (objectType === 'Account') {
        for (const clause of [
          `Name LIKE ${likePattern}`,
          `LastName LIKE ${likePattern}`,
        ]) {
          try {
            const result = await conn.query<{ Id: string }>(
              `SELECT Id FROM Account WHERE ${clause}${creatorClause} AND CreatedDate < ${cutoff}T00:00:00Z LIMIT 200`,
            );
            result.records.forEach((r) => ids.add(r.Id));
          } catch {
            // LastName only exists when Person Accounts are enabled
          }
        }
      } else {
        const nameField = buildCleanupNameField(objectType);
        const result = await conn.query<{ Id: string }>(
          `SELECT Id FROM ${objectType} WHERE ${nameField} LIKE ${likePattern}${creatorClause} AND CreatedDate < ${cutoff}T00:00:00Z LIMIT 200`,
        );
        result.records.forEach((r) => ids.add(r.Id));
      }

      if (ids.size > 0) {
        const idList = [...ids];
        await conn.sobject(objectType).del(idList);
        deleted += idList.length;
        console.log(`  Deleted ${idList.length} ${objectType} records older than ${days} days`);
      }
    } catch (err) {
      console.warn(`  Could not clean old ${objectType}: ${err}`);
    }
  }

  return deleted;
}

export function getCreatedRecords(): TestRecord[] {
  return [...createdRecords];
}

/** Register a record for cleanupTestRecords (e.g. after data-factory create). */
export function registerCreatedRecord(record: TestRecord): void {
  createdRecords.push(record);
  appendToManifest(record);
}
