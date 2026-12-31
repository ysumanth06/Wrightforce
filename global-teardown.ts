import * as dotenv from 'dotenv';
import * as path from 'path';
dotenv.config({ path: path.resolve(__dirname, '.env') });

import { cleanupManifestRecords } from './utils/test-data';
import { resetRunSeededRegistry } from './utils/seeded-registry';
import { revokeAllJwtConnections } from './utils/auth';

/**
 * Determine whether ephemeral JWT Bearer tokens should be revoked in globalTeardown.
 * Skips revocation during parallel sharded runs (`QA_SHARD=i/N` where `N > 1`) because
 * Salesforce JWT Bearer flow reuses the same active access token per User + Connected App,
 * so revoking in one finished shard would invalidate sibling shards still running.
 */
export function shouldRevokeJwtInTeardown(env: NodeJS.ProcessEnv = process.env): boolean {
  if (env.QA_REVOKE_JWT_ON_TEARDOWN?.trim().toLowerCase() === 'false') {
    return false;
  }
  const shard = env.QA_SHARD?.trim();
  if (shard) {
    const match = shard.match(/^(\d+)\/(\d+)$/);
    if (match && Number.parseInt(match[2], 10) > 1) {
      return false;
    }
  }
  return true;
}

/**
 * Runs once after all Playwright tests finish.
 * Cleans up all shared seeded records tracked in `test-results/seeded-records.json`
 * in reverse creation order (children before Master-Detail parents), and revokes
 * any ephemeral JWT Bearer tokens minted in this process when safe (non-sharded runs,
 * strictly after cleanup completes; never revokes local sf CLI sessions).
 */
export default async function globalTeardown(): Promise<void> {
  try {
    const deleted = await cleanupManifestRecords();
    if (deleted > 0) {
      console.log(`[sf-qa-automation] globalTeardown cleaned up ${deleted} seeded record(s).`);
    }
  } catch (err) {
    console.warn(`[sf-qa-automation] globalTeardown cleanup warning: ${err}`);
  } finally {
    resetRunSeededRegistry();
    if (shouldRevokeJwtInTeardown()) {
      await revokeAllJwtConnections().catch(() => {});
    }
  }
}
