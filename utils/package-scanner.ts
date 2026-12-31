import type { Connection } from 'jsforce';

export interface InstalledPackage {
  SubscriberPackageId: string;
  SubscriberPackageName: string;
  SubscriberPackageNamespace: string;
  SubscriberPackageVersionId: string;
  SubscriberPackageVersionNumber: string;
}

export interface PackageLicenseRow {
  Id: string;
  AllowedLicenses: number;
  UsedLicenses: number;
  Status: string;
}

export interface UserPackageLicenseRow {
  UserId: string;
  PackageLicenseId: string;
}

export interface PackageRegistry {
  packages: InstalledPackage[];
  namespaces: string[];
  /** username -> package license Ids (UserPackageLicense) */
  personaLicenseIds: Map<string, string[]>;
  /** PackageLicense Id -> capacity */
  licenseCapacity: Map<string, { total: number; used: number }>;
  /** SubscriberPackageNamespace -> display name */
  namespaceLabels: Map<string, string>;
  /** PackageLicense.Id -> NamespacePrefix (for gating) */
  licenseIdToNamespace: Map<string, string>;
}

/**
 * Discover installed managed packages and per-user package license assignments.
 */
export async function scanPackageRegistry(conn: Connection): Promise<PackageRegistry> {
  const packages: InstalledPackage[] = [];
  const namespaceLabels = new Map<string, string>();

  try {
    const sub = await conn.query<InstalledPackage>(
      `SELECT SubscriberPackageId, SubscriberPackageName, SubscriberPackageNamespace, SubscriberPackageVersionId, SubscriberPackageVersionNumber FROM InstalledSubscriberPackage ORDER BY SubscriberPackageName`,
    );
    for (const r of sub.records) {
      packages.push(r);
      if (r.SubscriberPackageNamespace) {
        namespaceLabels.set(r.SubscriberPackageNamespace, r.SubscriberPackageName);
      }
    }
  } catch {
    // Tooling/metadata API differences in some orgs
  }

  const licenseCapacity = new Map<string, { total: number; used: number }>();
  try {
    const lic = await conn.query<PackageLicenseRow & { Id: string }>(
      `SELECT Id, AllowedLicenses, UsedLicenses, Status FROM PackageLicense WHERE Status = 'Active'`,
    );
    for (const r of lic.records) {
      licenseCapacity.set(r.Id, { total: r.AllowedLicenses, used: r.UsedLicenses });
    }
  } catch {
    // ignore
  }

  const personaLicenseIds = new Map<string, string[]>();
  try {
    const upl = await conn.query<UserPackageLicenseRow>(
      `SELECT UserId, PackageLicenseId FROM UserPackageLicense`,
    );
    for (const r of upl.records) {
      const userId = r.UserId;
      const list = personaLicenseIds.get(userId) || [];
      list.push(r.PackageLicenseId);
      personaLicenseIds.set(userId, list);
    }
  } catch {
    // ignore
  }

  const namespaces = [...new Set(packages.map((p) => p.SubscriberPackageNamespace).filter(Boolean))] as string[];

  return {
    packages,
    namespaces,
    personaLicenseIds,
    licenseCapacity,
    namespaceLabels,
    licenseIdToNamespace: new Map(),
  };
}

/**
 * Populate licenseIdToNamespace from PackageLicense (Active).
 */
export async function enrichRegistryWithLicenseNamespaces(
  conn: Connection,
  reg: PackageRegistry,
): Promise<void> {
  reg.licenseIdToNamespace.clear();
  try {
    const rows = await conn.query<{ Id: string; NamespacePrefix: string | null }>(
      `SELECT Id, NamespacePrefix FROM PackageLicense WHERE Status = 'Active'`,
    );
    for (const r of rows.records) {
      if (r.NamespacePrefix) reg.licenseIdToNamespace.set(r.Id, r.NamespacePrefix);
    }
  } catch {
    try {
      const rows = await conn.query<{ Id: string; NamespacePrefix: string | null }>(
        `SELECT Id, NamespacePrefix FROM PackageLicense`,
      );
      for (const r of rows.records) {
        if (r.NamespacePrefix) reg.licenseIdToNamespace.set(r.Id, r.NamespacePrefix);
      }
    } catch {
      /* ignore */
    }
  }
}

export function isNamespaceOwnedField(fieldApiName: string, namespaces: string[]): boolean {
  const lower = fieldApiName.toLowerCase();
  return namespaces.some((ns) => lower.startsWith(`${ns.toLowerCase()}__`));
}
