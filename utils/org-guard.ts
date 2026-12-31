/**
 * Fail-closed Org Allowlist & Production Hard-Block (HC-1).
 *
 * Ensures no API mutation, metadata generation, seeding, cleanup, or browser test
 * can ever execute against Production or an unapproved Salesforce org.
 *
 * Allowlist resolution order (never stored in git):
 *   1. SF_QA_ALLOWLIST_JSON (CI / env JSON string)
 *   2. SF_QA_ALLOWLIST_PATH (custom file path)
 *   3. ~/.sf-qa-automation/allowlist.json (user home default)
 */

import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import type { Connection } from 'jsforce';
import { redactError } from './redact';

export const SF_ID_RE = /^[a-zA-Z0-9]{15}(?:[a-zA-Z0-9]{3})?$/;

export const EXIT_CODE_OK = 0;
export const EXIT_CODE_TEST_FAIL = 1;
export const EXIT_CODE_CONFIG_OR_ALLOWLIST = 2;
export const EXIT_CODE_CRITICAL_ABORT = 3;
export const EXIT_CODE_PRODUCTION_BLOCKED = 4;

export interface OrgAllowlist {
  approvedOrgIds: string[];
  approvedInstanceHosts: string[];
  allowSharedSandbox?: boolean;
  source?: string;
}

export interface AllowlistMatchResult {
  idMatch: boolean;
  hostMatch: boolean;
  matched: boolean;
  emptyAllowlist: boolean;
}

export interface VerifiedOrgIdentity {
  orgId15: string;
  orgId18: string;
  instanceUrl: string;
  instanceHost: string;
  isSandbox: boolean;
  organizationType?: string;
  instanceName?: string;
}

export type OrgGuardStage =
  | 'startup'
  | 'precheck'
  | 'matrix_start'
  | 'admin_recovery'
  | 'infra_retry_batch'
  | 'cleanup'
  | 'generate'
  | 'record'
  | 'verify';

export type OrgGuardErrorReason =
  | 'production_blocked'
  | 'allowlist_empty'
  | 'org_not_allowlisted'
  | 'invalid_org_id'
  | 'org_mismatch';

export interface VerifyApprovedOrgOptions {
  allowlistOverride?: OrgAllowlist;
  expectedOrgId15?: string;
}

export class OrgGuardError extends Error {
  public readonly exitCode: number;
  public readonly reason: OrgGuardErrorReason;

  constructor(
    message: string,
    exitCode: number,
    reason: OrgGuardErrorReason,
  ) {
    super(message);
    this.name = 'OrgGuardError';
    this.exitCode = exitCode;
    this.reason = reason;
  }
}

const PLACEHOLDER_TOKENS = [
  'xxxx',
  'example.invalid',
  'example.com',
  'company--qa',
  'your-org',
  'placeholder',
  '00d000000000000',
];

function isPlaceholder(value: string): boolean {
  const lower = value.trim().toLowerCase();
  if (!lower) return true;
  return PLACEHOLDER_TOKENS.some((tok) => lower.includes(tok));
}

/**
 * Validate a 15- or 18-char Salesforce ID and normalize to its 15-char canonical prefix.
 */
export function normalizeOrgId(orgId: string): string {
  const trimmed = (orgId || '').trim();
  if (!SF_ID_RE.test(trimmed)) {
    throw new OrgGuardError(
      `Invalid Salesforce Org ID format: "${trimmed}"`,
      EXIT_CODE_CONFIG_OR_ALLOWLIST,
      'invalid_org_id',
    );
  }
  return trimmed.slice(0, 15);
}

/**
 * Normalize a Salesforce URL or hostname to lowercase host without scheme/port/path.
 */
export function normalizeHost(urlOrHost: string): string {
  const trimmed = (urlOrHost || '').trim();
  if (!trimmed) return '';
  try {
    const withScheme = /^https?:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`;
    return new URL(withScheme).hostname.toLowerCase().replace(/\.$/, '');
  } catch {
    return trimmed
      .toLowerCase()
      .replace(/^https?:\/\//, '')
      .split('/')[0]
      .split(':')[0]
      .replace(/\.$/, '');
  }
}

/**
 * Default user-home path for the allowlist (outside any git repository).
 */
export function getDefaultAllowlistPath(): string {
  const customPath = process.env.SF_QA_ALLOWLIST_PATH?.trim();
  if (customPath) return path.resolve(customPath);
  const homeOverride = process.env.SF_QA_HOME?.trim();
  const baseDir = homeOverride ? path.resolve(homeOverride) : path.join(os.homedir(), '.sf-qa-automation');
  return path.join(baseDir, 'allowlist.json');
}

function sanitizeAllowlist(raw: Partial<OrgAllowlist> | null | undefined, source: string): OrgAllowlist {
  const rawIds = Array.isArray(raw?.approvedOrgIds) ? raw!.approvedOrgIds : [];
  const rawHosts = Array.isArray(raw?.approvedInstanceHosts) ? raw!.approvedInstanceHosts : [];

  const approvedOrgIds: string[] = [];
  for (const id of rawIds) {
    const s = String(id || '').trim();
    if (!s || isPlaceholder(s) || !SF_ID_RE.test(s)) continue;
    approvedOrgIds.push(s.slice(0, 15));
  }

  const approvedInstanceHosts: string[] = [];
  for (const h of rawHosts) {
    const s = String(h || '').trim();
    if (!s || isPlaceholder(s)) continue;
    const host = normalizeHost(s);
    if (host && !isPlaceholder(host)) approvedInstanceHosts.push(host);
  }

  return {
    approvedOrgIds: [...new Set(approvedOrgIds)],
    approvedInstanceHosts: [...new Set(approvedInstanceHosts)],
    allowSharedSandbox: Boolean(raw?.allowSharedSandbox),
    source,
  };
}

/**
 * Load allowlist from env JSON or disk. Never throws on missing file; returns empty allowlist (fail closed).
 */
export function loadAllowlist(overridePath?: string): OrgAllowlist {
  const envJson = process.env.SF_QA_ALLOWLIST_JSON?.trim();
  if (!overridePath && envJson) {
    try {
      const parsed = JSON.parse(envJson) as Partial<OrgAllowlist>;
      return sanitizeAllowlist(parsed, 'env:SF_QA_ALLOWLIST_JSON');
    } catch {
      return { approvedOrgIds: [], approvedInstanceHosts: [], source: 'env:SF_QA_ALLOWLIST_JSON(invalid)' };
    }
  }

  const filePath = overridePath ? path.resolve(overridePath) : getDefaultAllowlistPath();
  if (!fs.existsSync(filePath)) {
    return { approvedOrgIds: [], approvedInstanceHosts: [], source: `missing:${filePath}` };
  }

  try {
    const parsed = JSON.parse(fs.readFileSync(filePath, 'utf8')) as Partial<OrgAllowlist>;
    return sanitizeAllowlist(parsed, filePath);
  } catch {
    return { approvedOrgIds: [], approvedInstanceHosts: [], source: `invalid:${filePath}` };
  }
}

function isDeveloperEditionHost(host: string): boolean {
  return host.includes('-dev-ed.') || host.includes('.develop.');
}

/**
 * Determine if an org looks like Production using IsSandbox, OrganizationType,
 * and Salesforce hostname heuristics.
 *
 * Note: Salesforce sets `IsSandbox = false` on Developer Edition orgs (`*-dev-ed.my.salesforce.com` /
 * `*.develop.my.salesforce.com`). Those are recognized as non-production ONLY when both
 * `organizationType === 'Developer Edition'` (when queried) AND the host carries a dev-edition marker,
 * and they still fail closed unless explicitly enrolled in the allowlist.
 */
export function looksLikeProduction(
  instanceUrlOrHost: string,
  isSandbox?: boolean,
  organizationType?: string,
): boolean {
  const host = normalizeHost(instanceUrlOrHost);
  if (!host) return true; // fail closed on unknown host

  if (host === 'login.salesforce.com') return true;
  if (host === 'test.salesforce.com') return false;

  const isDevEdType = (organizationType || '').trim().toLowerCase() === 'developer edition';
  if (isSandbox === false) {
    // Allow Developer Edition orgs ONLY when OrganizationType explicitly confirms Developer Edition + dev-ed host
    if (isDevEdType && isDeveloperEditionHost(host)) {
      return false;
    }
    return true;
  }

  // Explicit sandbox / scratch / developer markers (when isSandbox is true or not yet queried)
  if (
    host.includes('.sandbox.') ||
    host.includes('.scratch.') ||
    isDeveloperEditionHost(host) ||
    host.includes('--') ||
    /^cs\d+\.salesforce\.com$/.test(host)
  ) {
    return false;
  }

  // Standard prod pods (naXX, euXX, apXX, umXX, etc.) or bare *.my.salesforce.com without sandbox markers
  if (
    /^(?:na|eu|ap|um|usa|ind|can|aus|swe|fra|sgp|jpn)\d+\.salesforce\.com$/.test(host) ||
    host.endsWith('.my.salesforce.com') ||
    host.endsWith('.lightning.force.com')
  ) {
    return isSandbox !== true;
  }

  return isSandbox !== true;
}

/**
 * Match org ID and instance host against the loaded allowlist.
 * Fail closed when both lists are empty. When both lists are populated, BOTH must match.
 */
export function matchAllowlist(
  orgId: string,
  instanceUrlOrHost: string,
  allowlist: OrgAllowlist,
): AllowlistMatchResult {
  const hasIds = allowlist.approvedOrgIds.length > 0;
  const hasHosts = allowlist.approvedInstanceHosts.length > 0;

  if (!hasIds && !hasHosts) {
    return { idMatch: false, hostMatch: false, matched: false, emptyAllowlist: true };
  }

  const normId = SF_ID_RE.test((orgId || '').trim()) ? orgId.trim().slice(0, 15) : '';
  const normHost = normalizeHost(instanceUrlOrHost);

  const idMatch = hasIds ? allowlist.approvedOrgIds.includes(normId) : false;
  const hostMatch = hasHosts ? allowlist.approvedInstanceHosts.includes(normHost) : false;

  let matched = false;
  if (hasIds && hasHosts) {
    matched = idMatch && hostMatch;
  } else if (hasIds) {
    matched = idMatch;
  } else {
    matched = hostMatch;
  }

  return { idMatch, hostMatch, matched, emptyAllowlist: false };
}

/**
 * Verify whether a URL is strictly localhost/loopback (for Target A local LWC preview).
 */
export function isLoopbackUrl(rawUrl: string): boolean {
  try {
    const parsed = new URL(rawUrl);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return false;
    const host = parsed.hostname.toLowerCase();
    return host === 'localhost' || host === '127.0.0.1' || host === '[::1]' || host === '::1';
  } catch {
    return false;
  }
}

const verifiedConnectionCache = new WeakMap<object, VerifiedOrgIdentity>();

function isOrgAllowlistArg(
  value: OrgAllowlist | VerifyApprovedOrgOptions | undefined,
): value is OrgAllowlist {
  return Boolean(value && 'approvedOrgIds' in value && 'approvedInstanceHosts' in value);
}

/**
 * Verify a live jsforce connection against Production heuristics, the fail-closed allowlist,
 * and (optionally) an expected 15-char Org ID to prevent cross-org persona mismatches.
 * Throws OrgGuardError with exitCode 4 (Production), 3 (org mismatch), or 2 (empty/unmatched allowlist).
 */
export async function verifyApprovedOrg(
  conn: Pick<Connection, 'instanceUrl' | 'query'>,
  stage: OrgGuardStage,
  allowlistOrOptions?: OrgAllowlist | VerifyApprovedOrgOptions,
): Promise<VerifiedOrgIdentity> {
  const allowlistOverride = isOrgAllowlistArg(allowlistOrOptions)
    ? allowlistOrOptions
    : allowlistOrOptions?.allowlistOverride;
  const expectedOrgId15Raw = isOrgAllowlistArg(allowlistOrOptions)
    ? undefined
    : allowlistOrOptions?.expectedOrgId15?.trim();

  const instanceUrl = (conn.instanceUrl || '').replace(/\/$/, '');
  const instanceHost = normalizeHost(instanceUrl);

  let orgRow:
    | { Id?: string; IsSandbox?: boolean; OrganizationType?: string; InstanceName?: string }
    | undefined;
  try {
    const res = await conn.query<{
      Id: string;
      IsSandbox: boolean;
      OrganizationType?: string;
      InstanceName?: string;
    }>('SELECT Id, IsSandbox, OrganizationType, InstanceName FROM Organization LIMIT 1');
    orgRow = res.records?.[0];
  } catch (err) {
    throw new OrgGuardError(
      `[org-guard:${stage}] Failed to verify Organization metadata (fail-closed): ${redactError(err)}`,
      EXIT_CODE_PRODUCTION_BLOCKED,
      'production_blocked',
    );
  }

  if (!orgRow?.Id || !SF_ID_RE.test(orgRow.Id)) {
    throw new OrgGuardError(
      `[org-guard:${stage}] Could not verify valid Organization.Id (fail-closed).`,
      EXIT_CODE_PRODUCTION_BLOCKED,
      'production_blocked',
    );
  }

  const orgId18 = orgRow.Id;
  const orgId15 = normalizeOrgId(orgId18);
  const isSandbox = Boolean(orgRow.IsSandbox);
  const organizationType = orgRow.OrganizationType;

  // 1. Production is ALWAYS refused (exit 4), even if misconfigured into an allowlist.
  if (looksLikeProduction(instanceUrl, isSandbox, organizationType)) {
    throw new OrgGuardError(
      `[org-guard:${stage}] PRODUCTION BLOCKED (exit 4): Refusing to run against Production or unverified org (host=${instanceHost}, IsSandbox=${isSandbox}, OrganizationType=${organizationType || 'unknown'}).`,
      EXIT_CODE_PRODUCTION_BLOCKED,
      'production_blocked',
    );
  }

  // 2. Allowlist check (fail closed when empty or unmatched)
  const allowlist = allowlistOverride ?? loadAllowlist();
  const match = matchAllowlist(orgId15, instanceUrl, allowlist);

  if (match.emptyAllowlist) {
    throw new OrgGuardError(
      `[org-guard:${stage}] Allowlist is missing or empty (${allowlist.source || getDefaultAllowlistPath()}). ` +
        `Enroll your QA sandbox Org ID and My Domain host in ${getDefaultAllowlistPath()} or set SF_QA_ALLOWLIST_JSON.`,
      EXIT_CODE_CONFIG_OR_ALLOWLIST,
      'allowlist_empty',
    );
  }

  if (!match.matched) {
    throw new OrgGuardError(
      `[org-guard:${stage}] Org is NOT allowlisted (host=${instanceHost}, idMatch=${match.idMatch}, hostMatch=${match.hostMatch}). ` +
        `Update ${allowlist.source || getDefaultAllowlistPath()} before running.`,
      EXIT_CODE_CONFIG_OR_ALLOWLIST,
      'org_not_allowlisted',
    );
  }

  // 3. Cross-org persona mismatch check (exit 3 Critical Abort)
  if (expectedOrgId15Raw) {
    const expectedNorm = normalizeOrgId(expectedOrgId15Raw);
    if (orgId15 !== expectedNorm) {
      throw new OrgGuardError(
        `[org-guard:${stage}] CRITICAL ABORT (exit 3): Connection resolved to org ${orgId15} (${instanceHost}), which does not match expected verified org ${expectedNorm}.`,
        EXIT_CODE_CRITICAL_ABORT,
        'org_mismatch',
      );
    }
  }

  return {
    orgId15,
    orgId18,
    instanceUrl,
    instanceHost,
    isSandbox,
    organizationType,
    instanceName: orgRow.InstanceName,
  };
}

/**
 * Verify a live connection once per connection object (WeakMap-cached) and always enforce
 * optional expectedOrgId15 matching without issuing redundant Organization SOQL queries.
 */
export async function verifyApprovedConnectionOnce(
  conn: Pick<Connection, 'instanceUrl' | 'query'>,
  stage: OrgGuardStage,
  expectedOrgId15?: string,
): Promise<VerifiedOrgIdentity> {
  const cached = verifiedConnectionCache.get(conn);
  if (cached) {
    if (expectedOrgId15?.trim()) {
      const expectedNorm = normalizeOrgId(expectedOrgId15);
      if (cached.orgId15 !== expectedNorm) {
        throw new OrgGuardError(
          `[org-guard:${stage}] CRITICAL ABORT (exit 3): Cached connection org ${cached.orgId15} (${cached.instanceHost}) does not match expected verified org ${expectedNorm}.`,
          EXIT_CODE_CRITICAL_ABORT,
          'org_mismatch',
        );
      }
    }
    return cached;
  }

  const verified = await verifyApprovedOrg(conn, stage, { expectedOrgId15 });
  verifiedConnectionCache.set(conn, verified);
  return verified;
}
