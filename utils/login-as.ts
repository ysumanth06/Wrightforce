/**
 * Opt-in Serial Admin "Login As" Engine & Exact-Name Identity Gate (HC-6, HC-8, HC-9).
 *
 * Allows enterprise QA teams to run multi-persona checks using ONE Admin session
 * (zero per-user logins or Connected App/JWT setup), while strictly enforcing:
 *   - Target display name contains "Test"
 *   - Serial execution (one user at a time, restore Admin before next)
 *   - Exact-name Login As banner verification (no prefix collisions)
 *   - Retry up to 3x on ERR_ABORTED only
 *   - CriticalAbort (exit 3) on exhausted admin restore or org mismatch
 */

import type { Page } from '@playwright/test';
import { EXIT_CODE_CRITICAL_ABORT, normalizeOrgId, SF_ID_RE } from './org-guard';
import { redactError, redactSecrets } from './redact';

export type CriticalAbortReason =
  | 'org_id_mismatch'
  | 'admin_auth_loss'
  | 'secret_exposure'
  | 'admin_restore_exhausted'
  | 'bulk_data_modification';

export class CriticalAbortError extends Error {
  public readonly exitCode = EXIT_CODE_CRITICAL_ABORT;
  public readonly reason: CriticalAbortReason;

  constructor(reason: CriticalAbortReason, message: string) {
    super(redactSecrets(`[CRITICAL_ABORT:${reason}] ${message}`));
    this.name = 'CriticalAbortError';
    this.reason = reason;
  }
}

export class LoginAsError extends Error {
  public readonly failureClass: 'err_aborted' | 'identity_gate' | 'admin_restore_failure' | 'invalid_test_user';

  constructor(
    failureClass: 'err_aborted' | 'identity_gate' | 'admin_restore_failure' | 'invalid_test_user',
    message: string,
  ) {
    super(redactSecrets(message));
    this.name = 'LoginAsError';
    this.failureClass = failureClass;
  }
}

function escapeRegex(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * Safety invariant: Login As may ONLY impersonate users whose display name contains "Test".
 */
export function assertTestUserName(displayName: string): void {
  const trimmed = (displayName || '').trim();
  if (!trimmed || !/test/i.test(trimmed)) {
    throw new LoginAsError(
      'invalid_test_user',
      `Login As refused: target user "${trimmed}" does not contain "Test" in its display name.`,
    );
  }
}

/**
 * Build Salesforce `servlet.su` URL for Admin Login As.
 */
export function buildLoginAsUrl(
  instanceUrl: string,
  orgId: string,
  userId: string,
  targetPath = '/lightning/page/home',
): string {
  const base = instanceUrl.replace(/\/$/, '');
  const oid = normalizeOrgId(orgId);
  if (!SF_ID_RE.test((userId || '').trim())) {
    throw new LoginAsError('invalid_test_user', `Invalid Salesforce User ID for Login As: "${userId}"`);
  }
  const normalizedTarget = targetPath.startsWith('/') ? targetPath : `/${targetPath}`;
  const params = new URLSearchParams({
    oid,
    suorgadminid: userId.trim(),
    retURL: `/${userId.trim()}`,
    targetURL: normalizedTarget,
  });
  return `${base}/servlet/servlet.su?${params.toString()}`;
}

/**
 * Exact-name Login As banner matcher (HC-9).
 * Matches "(Logged in as|Log out as) <name>" followed by EOL, whitespace, or punctuation
 * so "Test User" does NOT match "Test User Two".
 */
export function loginBannerMatches(bannerText: string, expectedDisplayName: string): boolean {
  const name = (expectedDisplayName || '').trim();
  if (!bannerText || !name) return false;
  const escaped = escapeRegex(name);
  const re = new RegExp(`(?:Logged in as|Log out as)\\s+${escaped}(?:$|[.,;:!?)(\\]\\r\\n—\\-|/])`, 'i');
  // Also allow "Logged in as <Name> (username)" where whitespace precedes '(' or end-of-phrase words like "Log out"
  const reFollowedByParenOrLogout = new RegExp(
    `(?:Logged in as|Log out as)\\s+${escaped}\\s*(?:\\(|Log\\s+out|$|[.,;:!?)\\]\\r\\n—\\-|/])`,
    'i',
  );
  return re.test(bannerText) || reFollowedByParenOrLogout.test(bannerText);
}

/**
 * Check whether the page currently displays Salesforce Login As chrome.
 */
export async function isInLoginAsChrome(page: Pick<Page, 'locator' | 'textContent'>): Promise<boolean> {
  const banner = page
    .locator('.oneSystemMessage, .loginAsMessage, a:has-text("Log out as"), span:has-text("Logged in as")')
    .first();
  if (await banner.isVisible().catch(() => false)) {
    return true;
  }
  const body = (await page.textContent('body').catch(() => '')) || '';
  return /\b(?:Logged in as|Log out as)\b/i.test(body);
}

/**
 * HC-9 Identity Gate: verify Login As chrome AND exact expected Test user display name.
 * Checks Login As banner element first -> getByText fallback -> body text fallback.
 */
export async function verifyLoginAsIdentity(
  page: Pick<Page, 'locator' | 'getByText' | 'textContent'>,
  expectedDisplayName: string,
  settleAttempts = 24,
  settleDelayMs = 500,
): Promise<boolean> {
  for (let attempt = 0; attempt < Math.max(1, settleAttempts); attempt++) {
    // 1. Banner element first
    const banner = page
      .locator('.oneSystemMessage, .loginAsMessage, header .system-message')
      .first();
    const bannerVisible = await banner.isVisible().catch(() => false);
    if (bannerVisible) {
      const text = (await banner.textContent().catch(() => '')) || '';
      if (loginBannerMatches(text, expectedDisplayName)) return true;
    }

    // 2. getByText fallback
    const textEl = page.getByText(/Logged in as|Log out as/i).first();
    if (await textEl.isVisible().catch(() => false)) {
      const text = (await textEl.textContent().catch(() => '')) || '';
      if (loginBannerMatches(text, expectedDisplayName)) return true;
    }

    // 3. Body text fallback with same exact-name rule
    const body = (await page.textContent('body').catch(() => '')) || '';
    if (loginBannerMatches(body, expectedDisplayName)) return true;

    if (attempt < settleAttempts - 1 && settleDelayMs > 0) {
      await new Promise((r) => setTimeout(r, settleDelayMs));
    }
  }
  return false;
}

export interface LoginAsOptions {
  instanceUrl: string;
  orgId: string;
  userId: string;
  displayName: string;
  targetPath?: string;
  maxErrAbortedRetries?: number;
  settleAttempts?: number;
  settleDelayMs?: number;
}

/**
 * Impersonate a Test user via `servlet.su`, retrying up to 3x ONLY on ERR_ABORTED,
 * then verifying exact-name identity via HC-9 identity gate.
 */
export async function loginAsUser(
  page: Pick<Page, 'goto' | 'locator' | 'getByText' | 'textContent'>,
  opts: LoginAsOptions,
): Promise<void> {
  assertTestUserName(opts.displayName);
  const url = buildLoginAsUrl(opts.instanceUrl, opts.orgId, opts.userId, opts.targetPath);
  const maxRetries = opts.maxErrAbortedRetries ?? 3;

  let navigated = false;
  let lastErr: unknown;
  for (let attempt = 1; attempt <= maxRetries; attempt++) {
    try {
      await page.goto(url, { waitUntil: 'domcontentloaded' });
      navigated = true;
      break;
    } catch (err) {
      lastErr = err;
      const msg = redactError(err);
      if (/ERR_ABORTED/i.test(msg) && attempt < maxRetries) {
        continue;
      }
      throw new LoginAsError(
        /ERR_ABORTED/i.test(msg) ? 'err_aborted' : 'identity_gate',
        `Login As navigation failed for "${opts.displayName}" (attempt ${attempt}/${maxRetries}): ${msg}`,
      );
    }
  }

  if (!navigated) {
    throw new LoginAsError(
      'err_aborted',
      `Login As navigation aborted for "${opts.displayName}": ${redactError(lastErr)}`,
    );
  }

  const verified = await verifyLoginAsIdentity(
    page,
    opts.displayName,
    opts.settleAttempts ?? 24,
    opts.settleDelayMs ?? 500,
  );
  if (!verified) {
    throw new LoginAsError(
      'identity_gate',
      `Identity gate failed: Login As banner did not confirm exact user "${opts.displayName}".`,
    );
  }
}

/**
 * Exit Login As by clicking "Log out as" and verifying Login As chrome is gone.
 * Throws LoginAsError('admin_restore_failure') if banner persists.
 */
export async function returnToAdmin(
  page: Pick<Page, 'locator' | 'getByText' | 'textContent'>,
): Promise<void> {
  const inLoginAs = await isInLoginAsChrome(page);
  if (!inLoginAs) return;

  const logoutLink = page
    .locator('a:has-text("Log out as"), .oneSystemMessage a, .loginAsMessage a')
    .first();
  if (!(await logoutLink.isVisible().catch(() => false))) {
    throw new LoginAsError(
      'admin_restore_failure',
      'Admin restore failed: Login As chrome detected but "Log out as" link not found.',
    );
  }

  await logoutLink.click();

  // Wait up to 10s for banner to disappear
  const deadline = Date.now() + 10_000;
  while (Date.now() < deadline) {
    if (!(await isInLoginAsChrome(page))) return;
    await new Promise((r) => setTimeout(r, 300));
  }

  throw new LoginAsError(
    'admin_restore_failure',
    'Admin restore failed: Login As banner remained visible after clicking "Log out as".',
  );
}
