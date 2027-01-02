import * as dotenv from 'dotenv';
import * as path from 'path';
dotenv.config({ path: path.resolve(__dirname, '..', '.env') });

import {
  compareMetadata,
  getCachedMetadata,
  getChangedObjects,
  hasMetadataChanges,
  printDiff,
  scanOrgMetadata,
} from '../utils/metadata-scanner';
import { loadPersonas } from '../utils/auth';
import { getQaConfig } from '../utils/qa-config';
import { buildBaselineContext } from '../generators/baseline-context';
import {
  formatDryRunTable,
  generateBaselineTests,
  parseGeneratorArgs,
  writeGeneratedSuites,
  type BaselineType,
} from '../generators/test-generator';

async function main(): Promise<void> {
  const options = parseGeneratorArgs(process.argv.slice(2));
  const qaCfg = getQaConfig();

  console.log('╔══════════════════════════════════════════════════╗');
  console.log('║   Proof - Metadata Drift Diff                    ║');
  console.log('╚══════════════════════════════════════════════════╝\n');
  console.log(`Objects: ${options.objects.join(', ')}`);
  console.log(`Regenerate changed objects: ${options.regenerate}\n`);

  const previous = getCachedMetadata(options.objects);
  if (!previous) {
    console.log('No previous metadata cache found. Scanning baseline snapshot now...');
    await scanOrgMetadata({
      objects: options.objects,
      profiles: options.profiles,
      refresh: true,
    });
    console.log('Baseline metadata cached. Re-run `npm run qa:diff` after org changes to see drift.');
    return;
  }

  let personas = loadPersonas();
  if (options.personas && options.personas.length > 0) {
    const wanted = new Set(options.personas.map((p) => p.toLowerCase()));
    personas = personas.filter((p) => wanted.has(p.name.toLowerCase()));
  }

  const current = await scanOrgMetadata({
    objects: options.objects,
    profiles: options.profiles,
    personas,
    refresh: true,
  });

  const diff = compareMetadata(previous, current);
  printDiff(diff);

  if (!hasMetadataChanges(diff)) {
    return;
  }

  const changedObjects = getChangedObjects(diff, options.objects);
  if (changedObjects.length > 0) {
    console.log(`\nChanged object(s): ${changedObjects.join(', ')}`);
  }

  if (!options.regenerate) {
    console.log('\nTip: pass `--regenerate` to rebuild baseline files only for objects with changes.');
    return;
  }

  if (changedObjects.length === 0) {
    console.log('\nOnly org-wide metadata (e.g. tabs) changed; regenerating tabs only.');
    const ctx = await buildBaselineContext({
      metadata: current,
      objects: options.objects,
      personas,
      maxFields: options.maxFields ?? qaCfg.maxFields,
      refresh: true,
    });
    const suites = generateBaselineTests(ctx, ['tabs']);
    writeGeneratedSuites(suites);
    console.log(formatDryRunTable(suites));
    return;
  }

  console.log(`\nRegenerating baseline files for: ${changedObjects.join(', ')}...`);
  const ctx = await buildBaselineContext({
    metadata: current,
    objects: changedObjects,
    personas,
    maxFields: options.maxFields ?? qaCfg.maxFields,
    refresh: true,
  });

  const baselineTypes = options.types?.filter((t): t is BaselineType => t !== 'flows');
  const suites = generateBaselineTests(ctx, baselineTypes);
  const written = writeGeneratedSuites(suites);
  console.log('\n' + formatDryRunTable(suites));
  console.log(`\nRegenerated ${written.length} file(s).`);
}

if (require.main === module) {
  main().catch((err) => {
    console.error('Diff failed:', err);
    process.exit(1);
  });
}
