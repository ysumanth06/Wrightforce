import * as fs from 'fs';
import * as path from 'path';
import { getConnection, getPersona } from './auth';
import { createSmartRecord } from './data-factory';
import { registerCreatedRecord } from './test-data';
import { qaPrefix } from './sf-helpers';
import { getQaConfig, isQaReadOnly } from './qa-config';
import { SF_ID_RE, verifyApprovedConnectionOnce } from './org-guard';

const REGISTRY_FILE = path.resolve(__dirname, '..', 'test-results', 'run-seeded-objects.json');
const LOCK_FILE = path.resolve(__dirname, '..', 'test-results', 'run-seeded-objects.lock');

type SeededMap = Record<string, { id: string; objectType: string; createdAt: string }>;

function ensureResultsDir(): void {
  const dir = path.dirname(REGISTRY_FILE);
  if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
}

function readRegistry(): SeededMap {
  if (!fs.existsSync(REGISTRY_FILE)) return {};
  try {
    const parsed = JSON.parse(fs.readFileSync(REGISTRY_FILE, 'utf8'));
    return parsed && typeof parsed === 'object' ? (parsed as SeededMap) : {};
  } catch {
    return {};
  }
}

function writeRegistry(map: SeededMap): void {
  ensureResultsDir();
  const tmp = `${REGISTRY_FILE}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(map, null, 2));
  fs.renameSync(tmp, REGISTRY_FILE);
}

async function withFileLock<T>(fn: () => Promise<T>): Promise<T> {
  ensureResultsDir();
  const deadline = Date.now() + 30_000;
  let fd: number | null = null;

  while (fd === null) {
    try {
      fd = fs.openSync(LOCK_FILE, 'wx');
    } catch {
      // Remove stale lock older than 60s
      try {
        const st = fs.statSync(LOCK_FILE);
        if (Date.now() - st.mtimeMs > 60_000) fs.unlinkSync(LOCK_FILE);
      } catch {
        // lock released concurrently
      }
      if (Date.now() > deadline) {
        throw new Error('Timed out waiting for seeded-record registry lock.');
      }
      await new Promise((r) => setTimeout(r, 100));
    }
  }

  try {
    return await fn();
  } finally {
    try {
      fs.closeSync(fd);
    } catch {
      /* ignore */
    }
    try {
      fs.unlinkSync(LOCK_FILE);
    } catch {
      /* ignore */
    }
  }
}

/** Clear the per-run shared seeded-object registry (called in globalSetup & globalTeardown). */
export function resetRunSeededRegistry(): void {
  for (const file of [REGISTRY_FILE, LOCK_FILE]) {
    if (fs.existsSync(file)) {
      try {
        fs.unlinkSync(file);
      } catch {
        /* ignore */
      }
    }
  }
}

/**
 * Return a shared seeded record ID for `objectName` within the current Playwright run.
 * In read-only mode (HC-7), returns a pre-approved existing record ID from `qa.config.json`
 * (`approvedRecords`) with zero DML, or throws if none is configured.
 * Otherwise seeds at most ONE record per object across all spec files and workers.
 */
export async function getOrSeedRecord(
  objectName: string,
  seedingPersonaName: string,
): Promise<string> {
  if (isQaReadOnly()) {
    const approved = getQaConfig().approvedRecords[objectName]?.trim();
    if (approved && SF_ID_RE.test(approved)) {
      return approved;
    }
    throw new Error(
      `BLOCKED (read-only mode): No valid approvedRecords["${objectName}"] configured and seeding is disabled (--read-only).`,
    );
  }

  const fast = readRegistry()[objectName];
  if (fast?.id) return fast.id;

  return withFileLock(async () => {
    const map = readRegistry();
    if (map[objectName]?.id) return map[objectName].id;

    const seedConn = await getConnection(getPersona(seedingPersonaName));
    await verifyApprovedConnectionOnce(
      seedConn,
      'startup',
      process.env.QA_VERIFIED_ORG_ID15?.trim() || undefined,
    );
    const created = await createSmartRecord(seedConn, objectName, { namePrefix: qaPrefix() });
    registerCreatedRecord({
      id: created.id,
      objectType: objectName,
      name: `${qaPrefix()}-Baseline-${objectName}`,
    });

    map[objectName] = {
      id: created.id,
      objectType: objectName,
      createdAt: new Date().toISOString(),
    };
    writeRegistry(map);
    return created.id;
  });
}
