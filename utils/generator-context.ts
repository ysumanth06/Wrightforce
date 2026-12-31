import type { Connection } from 'jsforce';
import type { PackageRegistry } from './package-scanner';

/** Shared context for generators (package licenses, describe, etc.). */
export interface GeneratorContext {
  conn: Connection;
  /** Profile name (Salesforce) → licensed NamespacePrefix values from UserPackageLicense */
  licensedByProfile: Map<string, Set<string>>;
  registry: PackageRegistry;
}
