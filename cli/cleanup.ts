import * as dotenv from 'dotenv';
import * as path from 'path';
dotenv.config({ path: path.resolve(__dirname, '..', '.env') });

import { cleanupByPrefix, cleanupOlderThan } from '../utils/test-data';
import { cleanupOldReports, cleanupOldScreenshots } from '../utils/excel-reporter';
import { qaPrefix } from '../utils/sf-helpers';
import { getQaAutoCleanupDays } from '../utils/qa-config';
import { getAdminConnection } from '../utils/auth';
import { OrgGuardError, verifyApprovedOrg } from '../utils/org-guard';
import { redactError } from '../utils/redact';

interface CleanupOptions {
  olderThan?: number;
  reports?: number;
  all?: boolean;
  objects?: string[];
  forceDefaultPrefix?: boolean;
  allUsers?: boolean;
}

function parseArgs(): CleanupOptions {
  const args = process.argv.slice(2);
  const options: CleanupOptions = {};

  for (let i = 0; i < args.length; i++) {
    switch (args[i]) {
      case '--older-than':
        options.olderThan = parseInt(args[++i] || '0');
        break;
      case '--reports':
        options.reports = parseInt(args[++i] || '30');
        break;
      case '--all':
        options.all = true;
        break;
      case '--objects':
        options.objects = (args[++i] || '').split(',').map((s) => s.trim());
        break;
      case '--force-default-prefix':
        options.forceDefaultPrefix = true;
        break;
      case '--all-users':
        options.allUsers = true;
        break;
    }
  }

  return options;
}

async function main(): Promise<void> {
  const options = parseArgs();
  const prefix = qaPrefix();
  const retentionDays = getQaAutoCleanupDays();

  console.log('╔══════════════════════════════════════════════════╗');
  console.log('║   SF QA Automation - Cleanup                     ║');
  console.log('╚══════════════════════════════════════════════════╝');
  console.log(`\nQA Prefix: ${prefix}`);

  let orgRecordsDeleted = 0;
  let localFilesDeleted = 0;

  const willTouchOrg =
    Boolean(options.all) || options.olderThan !== undefined || (!options.reports && !options.all);
  if (willTouchOrg) {
    const adminConn = await getAdminConnection();
    try {
      const verified = await verifyApprovedOrg(adminConn, 'cleanup');
      console.log(`✅ Org guard verified approved sandbox (${verified.instanceHost})`);
    } catch (err) {
      if (err instanceof OrgGuardError) {
        console.error(`❌ ${err.message}`);
        process.exit(err.exitCode);
      }
      throw err;
    }
  }

  const cleanupScope = {
    forceDefaultPrefix: options.forceDefaultPrefix,
    requireNonDefaultPrefix: Boolean(options.all),
    allUsers: options.allUsers,
  };

  if (options.all) {
    console.log(`\n--- Cleaning all org records with prefix "${prefix}" ---\n`);
    orgRecordsDeleted = await cleanupByPrefix(undefined, options.objects, cleanupScope);
  } else if (options.olderThan !== undefined || (!options.reports && !options.all)) {
    const days = options.olderThan ?? retentionDays;
    console.log(`\n--- Cleaning org records older than ${days} days ---\n`);
    orgRecordsDeleted = await cleanupOlderThan(days, undefined, options.objects, cleanupScope);
  }

  if (options.all || options.reports !== undefined || options.olderThan === undefined) {
    const reportDays = options.reports ?? retentionDays;
    console.log(`\n--- Cleaning local reports/screenshots older than ${reportDays} days ---\n`);

    const reportsDeleted = cleanupOldReports(reportDays);
    const screenshotsDeleted = cleanupOldScreenshots(reportDays);
    localFilesDeleted = reportsDeleted + screenshotsDeleted;

    console.log(`  Reports deleted: ${reportsDeleted}`);
    console.log(`  Screenshots deleted: ${screenshotsDeleted}`);
  }

  console.log('\n--- Summary ---\n');
  console.log(`  Org records deleted: ${orgRecordsDeleted}`);
  console.log(`  Local files deleted: ${localFilesDeleted}`);
  console.log('\n✅ Cleanup complete.');
}

main().catch((err) => {
  console.error('Cleanup failed:', redactError(err));
  process.exit(err instanceof OrgGuardError ? err.exitCode : 1);
});
