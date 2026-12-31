import { chromium, type Browser } from '@playwright/test';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { getQaBrowserChannel, type QaBrowserChannel } from './qa-config';

/** Resolve active enterprise browser channel (`chrome` or `msedge`). */
export function resolveBrowserChannel(override?: string): QaBrowserChannel {
  const candidate = (override ?? process.env.PLAYWRIGHT_BROWSER_CHANNEL ?? '').trim().toLowerCase();
  if (candidate === 'msedge') return 'msedge';
  if (candidate === 'chrome') return 'chrome';
  return getQaBrowserChannel();
}

export function browserDisplayName(channel: QaBrowserChannel = resolveBrowserChannel()): string {
  return channel === 'msedge' ? 'Microsoft Edge' : 'Google Chrome';
}

/** Short line repeated in errors so users know what to do (CLI, doctor, global setup). */
export const CHROME_INSTALL_THEN_RETRY =
  'Install Google Chrome or Microsoft Edge from your enterprise software catalog (set PLAYWRIGHT_BROWSER_CHANNEL=msedge for Edge), then try again. This project uses the system enterprise browser and does not download Playwright’s Chromium.';

/**
 * Locate a locally cached Playwright Chromium binary (informational tip for Linux/CI dev boxes).
 */
export function findCachedPlaywrightChromeHint(): string | null {
  const cacheRoot = path.join(os.homedir(), '.cache', 'ms-playwright');
  if (!fs.existsSync(cacheRoot)) return null;
  try {
    const dirs = fs.readdirSync(cacheRoot).filter((d) => d.startsWith('chromium-')).sort().reverse();
    for (const d of dirs) {
      for (const rel of ['chrome-linux64/chrome', 'chrome-linux/chrome']) {
        const candidate = path.join(cacheRoot, d, rel);
        if (fs.existsSync(candidate)) return candidate;
      }
    }
  } catch {
    return null;
  }
  return null;
}

/**
 * Launch the configured system enterprise browser via Playwright (`channel: 'chrome'` or `'msedge'`),
 * or an explicit `PLAYWRIGHT_CHROME_PATH` override for Linux/CI hosts.
 */
export async function launchGoogleChromeOnly(
  options: { headless?: boolean; channel?: QaBrowserChannel } = {},
): Promise<Browser> {
  const headless = options.headless ?? true;
  const customBrowserPath = process.env.PLAYWRIGHT_CHROME_PATH?.trim();
  const channel = resolveBrowserChannel(options.channel);
  const displayName = browserDisplayName(channel);
  try {
    return customBrowserPath
      ? await chromium.launch({ executablePath: customBrowserPath, headless })
      : await chromium.launch({ channel, headless });
  } catch (cause) {
    const detail = cause instanceof Error ? cause.message : String(cause);
    const cachedHint = !customBrowserPath ? findCachedPlaywrightChromeHint() : null;
    const parts = [
      `${displayName} (channel: ${channel}) is not installed on this machine, or it could not be started.`,
      CHROME_INSTALL_THEN_RETRY,
      ...(cachedHint ? [`Tip (Linux/dev): export PLAYWRIGHT_CHROME_PATH="${cachedHint}"`] : []),
      `(Technical detail: ${detail})`,
    ];
    throw new Error(parts.join(' '));
  }
}

export const launchEnterpriseBrowser = launchGoogleChromeOnly;
