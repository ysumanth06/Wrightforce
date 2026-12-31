import type { Connection } from 'jsforce';
import type { PackageRegistry } from './package-scanner';
import { scanPackageRegistry, enrichRegistryWithLicenseNamespaces } from './package-scanner';
import type { Persona } from './auth';
import { quoteSoqlString, validateSalesforceId } from './soql';

/**
 * Determine whether a component API name belongs to an installed managed package namespace.
 * A component is namespaced ONLY if its API name starts with `<installed namespace>__`.
 * Custom objects/fields like `My_Object__c` return `null`.
 */
export function namespaceFromApiName(
  apiName: string,
  installedNamespaces: readonly string[] = [],
): string | null {
  if (!apiName || installedNamespaces.length === 0) return null;
  const lower = apiName.toLowerCase();
  for (const ns of installedNamespaces) {
    if (!ns) continue;
    if (lower.startsWith(`${ns.toLowerCase()}__`)) {
      return ns;
    }
  }
  return null;
}

/**
 * Licensed NamespacePrefix values for a user (from UserPackageLicense -> PackageLicense).
 */
export async function getLicensedNamespacesForUser(
  conn: Connection,
  username: string,
  reg: PackageRegistry,
): Promise<Set<string>> {
  const out = new Set<string>();
  const uq = await conn.query<{ Id: string }>(
    `SELECT Id FROM User WHERE Username = ${quoteSoqlString(username)} LIMIT 1`,
  );
  if (uq.records.length === 0) return out;
  const uid = validateSalesforceId(uq.records[0].Id);

  try {
    const upl = await conn.query<{ PackageLicenseId: string }>(
      `SELECT PackageLicenseId FROM UserPackageLicense WHERE UserId = '${uid}'`,
    );
    for (const r of upl.records) {
      const ns = reg.licenseIdToNamespace.get(r.PackageLicenseId);
      if (ns) out.add(ns);
    }
  } catch {
    /* ignore */
  }

  return out;
}

/**
 * Licensed namespaces keyed by persona name (exact per-user license assignment).
 */
export async function buildLicensedNamespacesByPersona(
  conn: Connection,
  personas: Persona[],
  reg: PackageRegistry,
): Promise<Map<string, Set<string>>> {
  const map = new Map<string, Set<string>>();
  for (const p of personas) {
    const ns = await getLicensedNamespacesForUser(conn, p.username, reg);
    map.set(p.name, ns);
  }
  return map;
}

/**
 * Union of licensed namespaces for all personas sharing the same expected Salesforce profile name.
 * Retained for backward compatibility with flow-skeleton-generator.
 */
export async function buildLicensedNamespacesByProfile(
  conn: Connection,
  personas: Persona[],
  reg: PackageRegistry,
): Promise<Map<string, Set<string>>> {
  const map = new Map<string, Set<string>>();
  for (const p of personas) {
    const profile = p.expected.profile || p.name;
    const ns = await getLicensedNamespacesForUser(conn, p.username, reg);
    if (!map.has(profile)) map.set(profile, new Set());
    for (const n of ns) map.get(profile)!.add(n);
  }
  return map;
}

/**
 * Check whether a persona (or profile key) holds a package licence for a component API name.
 * Standard and non-packaged components always return `true`.
 */
export function personaHasPackageAccess(
  licensedByPersona: Map<string, Set<string>> | Record<string, readonly string[]>,
  personaKey: string,
  fieldOrObjectApi: string,
  installedNamespaces: readonly string[],
): boolean {
  const ns = namespaceFromApiName(fieldOrObjectApi, installedNamespaces);
  if (!ns) return true;
  if (licensedByPersona instanceof Map) {
    const set = licensedByPersona.get(personaKey);
    if (!set) return false;
    return set.has(ns);
  }
  const list = licensedByPersona[personaKey];
  if (!list) return false;
  return list.includes(ns);
}

/**
 * Legacy profile-based check, updated to require installedNamespaces so custom objects are never misclassified.
 */
export function profileHasPackageAccess(
  licensedByProfile: Map<string, Set<string>>,
  profileName: string,
  fieldOrObjectApi: string,
  installedNamespaces: readonly string[] = [],
): boolean {
  const ns = namespaceFromApiName(fieldOrObjectApi, installedNamespaces);
  if (!ns) return true;
  const set = licensedByProfile.get(profileName);
  if (set === undefined) return false;
  return set.has(ns);
}

export async function loadRegistryForGenerators(conn: Connection): Promise<PackageRegistry> {
  const reg = await scanPackageRegistry(conn);
  await enrichRegistryWithLicenseNamespaces(conn, reg);
  return reg;
}

/** True if at least one persona/profile has a license for the component's installed namespace. */
export function anyPersonaHasNamespaceLicense(
  licensedMap: Map<string, Set<string>>,
  apiName: string,
  installedNamespaces: readonly string[] = [],
): boolean {
  const ns = namespaceFromApiName(apiName, installedNamespaces);
  if (!ns) return true;
  for (const set of licensedMap.values()) {
    if (set.has(ns)) return true;
  }
  return false;
}
