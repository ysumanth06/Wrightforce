import * as dotenv from 'dotenv';
import * as fs from 'fs';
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
import { getAdminConnection, loadPersonas } from '../utils/auth';
import { OrgGuardError, verifyApprovedOrg } from '../utils/org-guard';
import { redactError } from '../utils/redact';
import { buildLicensedNamespacesByProfile, loadRegistryForGenerators } from '../utils/package-license-gating';
import type { GeneratorContext } from '../utils/generator-context';
import { getQaConfig, getQaDefaultObjects } from '../utils/qa-config';
import { buildBaselineContext, type BaselineContext, type GeneratedSuite } from './baseline-context';
import { generateCrudBaseline } from './crud-lifecycle-generator';
import { generateFlsBaseline } from './field-test-generator';
import { generateActionsBaseline } from './action-test-generator';
import { generateRecordTypeBaseline } from './recordtype-test-generator';
import { generatePicklistBaseline } from './picklist-test-generator';
import { generateTabsBaseline } from './tab-test-generator';
import { generateRelatedListsBaseline } from './related-list-test-generator';
import { generateCompactLayoutBaseline } from './compact-layout-generator';
import { generateHelptextBaseline } from './helptext-generator';
import { generateDefaultsBaseline } from './default-value-generator';
import { generateEdgeCasesBaseline } from './edge-case-generator';
import { generateSharingBaseline } from './sharing-test-generator';
import { generateVrBaseline } from './vr-test-generator';
import { generateFlowSkeletons } from './flow-skeleton-generator';

const GENERATED_DIR = path.resolve(__dirname, '..', 'tests', 'generated');

export const ALL_BASELINE_TYPES = [
  'crud',
  'fls',
  'actions',
  'recordtype',
  'picklist',
  'tabs',
  'relatedlists',
  'compact',
  'helptext',
  'defaults',
  'edge',
  'sharing',
  'vr',
] as const;

export type BaselineType = (typeof ALL_BASELINE_TYPES)[number];

const TYPE_ALIASES: Record<string, BaselineType | 'flows'> = {
  crud: 'crud',
  fls: 'fls',
  fields: 'fls',
  actions: 'actions',
  recordtype: 'recordtype',
  recordtypes: 'recordtype',
  picklist: 'picklist',
  picklists: 'picklist',
  tabs: 'tabs',
  tab: 'tabs',
  relatedlists: 'relatedlists',
  relatedlist: 'relatedlists',
  compact: 'compact',
  helptext: 'helptext',
  defaults: 'defaults',
  defaultval: 'defaults',
  edge: 'edge',
  sharing: 'sharing',
  vr: 'vr',
  flows: 'flows',
};

export interface GeneratorOptions {
  objects: string[];
  profiles?: string[];
  personas?: string[];
  refresh: boolean;
  types?: Array<BaselineType | 'flows'>;
  diff: boolean;
  regenerate: boolean;
  maxFields?: number;
  dryRun: boolean;
}

/**
 * 0.3 Parse CLI flags strictly first, then positional object names so flags never leak into `objects`.
 */
export function parseGeneratorArgs(
  argv: readonly string[],
  defaultObjects: readonly string[] = getQaDefaultObjects(),
): GeneratorOptions {
  const options: GeneratorOptions = {
    objects: [],
    refresh: false,
    diff: false,
    regenerate: false,
    dryRun: false,
  };

  const splitList = (raw: string | undefined): string[] =>
    (raw || '')
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--') continue;

    switch (arg) {
      case '--object':
        if (argv[i + 1] && !argv[i + 1].startsWith('-')) {
          options.objects.push(argv[++i].trim());
        }
        break;
      case '--objects':
        if (argv[i + 1] && !argv[i + 1].startsWith('-')) {
          options.objects.push(...splitList(argv[++i]));
        }
        break;
      case '--profiles':
        if (argv[i + 1] && !argv[i + 1].startsWith('-')) {
          options.profiles = splitList(argv[++i]);
        }
        break;
      case '--personas':
        if (argv[i + 1] && !argv[i + 1].startsWith('-')) {
          options.personas = splitList(argv[++i]);
        }
        break;
      case '--refresh':
        options.refresh = true;
        break;
      case '--diff':
        options.diff = true;
        options.refresh = true;
        break;
      case '--regenerate':
        options.regenerate = true;
        break;
      case '--dry-run':
        options.dryRun = true;
        break;
      case '--max-fields': {
        const raw = argv[++i];
        const parsed = Number.parseInt(raw || '', 10);
        if (Number.isFinite(parsed) && parsed > 0) {
          options.maxFields = parsed;
        }
        break;
      }
      case '--type':
      case '--types': {
        const items = splitList(argv[++i]);
        const normalized: Array<BaselineType | 'flows'> = [];
        for (const item of items) {
          const mapped = TYPE_ALIASES[item.toLowerCase()];
          if (mapped) {
            normalized.push(mapped);
          } else {
            console.warn(`Warning: unknown --types value "${item}" ignored.`);
          }
        }
        options.types = [...new Set(normalized)];
        break;
      }
      default:
        // Only treat non-flag positional tokens as object API names; ignore unknown flags.
        if (!arg.startsWith('-')) {
          options.objects.push(...splitList(arg));
        }
        break;
    }
  }

  options.objects = [...new Set(options.objects)];
  if (options.objects.length === 0) {
    options.objects = [...defaultObjects];
  }

  return options;
}

/**
 * Pure orchestrator: runs all selected baseline generators against `ctx` and returns GeneratedSuite[].
 */
export function generateBaselineTests(
  ctx: BaselineContext,
  selectedTypes?: readonly BaselineType[],
): GeneratedSuite[] {
  const typesToRun: readonly BaselineType[] =
    selectedTypes && selectedTypes.length > 0 ? selectedTypes : ALL_BASELINE_TYPES;
  const typeSet = new Set<BaselineType>(typesToRun);

  const suites: GeneratedSuite[] = [];

  for (const objectName of ctx.objects) {
    const perObjectGenerators: Array<[BaselineType, (obj: string, c: BaselineContext) => GeneratedSuite | null]> = [
      ['crud', generateCrudBaseline],
      ['fls', generateFlsBaseline],
      ['actions', generateActionsBaseline],
      ['recordtype', generateRecordTypeBaseline],
      ['picklist', generatePicklistBaseline],
      ['relatedlists', generateRelatedListsBaseline],
      ['compact', generateCompactLayoutBaseline],
      ['helptext', generateHelptextBaseline],
      ['defaults', generateDefaultsBaseline],
      ['edge', generateEdgeCasesBaseline],
      ['sharing', generateSharingBaseline],
      ['vr', generateVrBaseline],
    ];

    for (const [type, fn] of perObjectGenerators) {
      if (!typeSet.has(type)) continue;
      const suite = fn(objectName, ctx);
      if (suite) suites.push(suite);
    }
  }

  if (typeSet.has('tabs')) {
    const tabSuite = generateTabsBaseline(ctx);
    if (tabSuite) suites.push(tabSuite);
  }

  return suites;
}

/**
 * Format a clean count table by object, type, and persona for `--dry-run`.
 */
export function formatDryRunTable(suites: readonly GeneratedSuite[]): string {
  const personas = [...new Set(suites.flatMap((s) => s.tests.map((t) => t.persona)))].sort();
  const rows: Array<{ object: string; type: string; counts: Record<string, number>; total: number }> = [];

  for (const s of suites) {
    const counts: Record<string, number> = {};
    for (const p of personas) counts[p] = 0;
    for (const t of s.tests) {
      counts[t.persona] = (counts[t.persona] || 0) + 1;
    }
    rows.push({ object: s.objectName, type: s.type, counts, total: s.tests.length });
  }

  const header = ['Object', 'Type', ...personas, 'Total'];
  const tableLines = [
    `| ${header.join(' | ')} |`,
    `| ${header.map(() => '---').join(' | ')} |`,
  ];

  let grandTotal = 0;
  for (const r of rows) {
    grandTotal += r.total;
    const cols = [r.object, r.type, ...personas.map((p) => String(r.counts[p] || 0)), String(r.total)];
    tableLines.push(`| ${cols.join(' | ')} |`);
  }

  const totalByPersona = personas.map((p) =>
    String(rows.reduce((sum, r) => sum + (r.counts[p] || 0), 0)),
  );
  tableLines.push(`| **Total** | | ${totalByPersona.join(' | ')} | **${grandTotal}** |`);

  return tableLines.join('\n');
}

export function writeGeneratedSuites(
  suites: readonly GeneratedSuite[],
  outDir: string = GENERATED_DIR,
): string[] {
  if (!fs.existsSync(outDir)) {
    fs.mkdirSync(outDir, { recursive: true });
  }
  const written: string[] = [];
  for (const s of suites) {
    const filepath = path.join(outDir, s.fileName);
    fs.writeFileSync(filepath, s.content, 'utf8');
    written.push(filepath);
  }
  return written;
}

async function main(): Promise<void> {
  const options = parseGeneratorArgs(process.argv.slice(2));
  const qaCfg = getQaConfig();

  console.log('╔══════════════════════════════════════════════════╗');
  console.log('║   SF QA Automation - Baseline Test Generator     ║');
  console.log('╚══════════════════════════════════════════════════╝');
  console.log(`\nObjects: ${options.objects.join(', ')}`);
  if (options.personas) console.log(`Personas: ${options.personas.join(', ')}`);
  if (options.types) console.log(`Types: ${options.types.join(', ')}`);
  console.log(`Max fields: ${options.maxFields ?? qaCfg.maxFields}`);
  console.log(`Dry run: ${options.dryRun}`);
  console.log(`Refresh: ${options.refresh}\n`);

  const adminConn = await getAdminConnection();
  try {
    const verified = await verifyApprovedOrg(adminConn, 'generate');
    const orgKindLabel = verified.isSandbox
      ? 'approved sandbox'
      : verified.organizationType === 'Developer Edition'
        ? 'approved dev org'
        : 'approved non-Production org';
    console.log(`✅ Org guard verified ${orgKindLabel} (${verified.instanceHost})\n`);
  } catch (err) {
    if (err instanceof OrgGuardError) {
      console.error(`❌ ${err.message}`);
      process.exit(err.exitCode);
    }
    throw err;
  }

  let allPersonas = loadPersonas();
  if (options.personas && options.personas.length > 0) {
    const wanted = new Set(options.personas.map((p) => p.toLowerCase()));
    allPersonas = allPersonas.filter((p) => wanted.has(p.name.toLowerCase()));
  }

  let targetObjects = [...options.objects];

  if (options.diff) {
    const previousMetadata = getCachedMetadata(options.objects);
    if (previousMetadata) {
      console.log('Scanning fresh metadata for diff comparison...');
      const currentMetadata = await scanOrgMetadata({
        objects: options.objects,
        profiles: options.profiles,
        personas: allPersonas,
        refresh: true,
      });
      const diff = compareMetadata(previousMetadata, currentMetadata);
      printDiff(diff);

      if (!options.regenerate) {
        return;
      }
      if (!hasMetadataChanges(diff)) {
        console.log('Nothing to regenerate.');
        return;
      }
      targetObjects = getChangedObjects(diff, options.objects);
      if (targetObjects.length === 0) {
        console.log('No object-scoped baseline changes detected to regenerate.');
        return;
      }
      console.log(`\nRegenerating baseline files for changed object(s): ${targetObjects.join(', ')}`);
    } else {
      console.log('No previous metadata cache found. Running full scan...');
    }
  }

  const metadata = await scanOrgMetadata({
    objects: targetObjects,
    profiles: options.profiles,
    personas: allPersonas,
    refresh: options.refresh,
  });

  const ctx = await buildBaselineContext({
    metadata,
    objects: targetObjects,
    personas: allPersonas,
    maxFields: options.maxFields ?? qaCfg.maxFields,
    refresh: options.refresh,
  });

  const baselineTypes = options.types?.filter((t): t is BaselineType => t !== 'flows');
  const suites = generateBaselineTests(ctx, baselineTypes);

  // Print skipped personas, package-licence skips, and truncated fields
  if (ctx.skippedPersonas.length > 0) {
    console.log('\n--- Skipped Personas ---');
    for (const sp of ctx.skippedPersonas) {
      console.log(`  - ${sp.personaName}: ${sp.reason}`);
    }
  }

  const allLicenseSkips = suites.flatMap((s) => s.skippedByLicense);
  if (allLicenseSkips.length > 0) {
    console.log('\n--- Skipped (Package Licence) ---');
    const uniqueMsgs = new Set(
      allLicenseSkips.map((e) => `${e.personaName} | ${e.component} — ${e.message}`),
    );
    for (const msg of uniqueMsgs) console.log(`  - ${msg}`);
  }

  const allTruncated = suites.flatMap((s) => s.truncatedFields);
  if (allTruncated.length > 0) {
    console.log('\n--- Truncated Fields (--max-fields) ---');
    for (const tr of allTruncated) {
      console.log(
        `  - ${tr.objectName} (${tr.persona}): kept ${tr.kept}, omitted ${tr.omitted.length} (${tr.omitted.slice(0, 8).join(', ')}${tr.omitted.length > 8 ? ', ...' : ''})`,
      );
    }
  }

  if (options.dryRun) {
    console.log('\n--- Dry-Run Test Counts ---\n');
    console.log(formatDryRunTable(suites));
    console.log('\n(Dry run: no files written.)');
    return;
  }

  const written = writeGeneratedSuites(suites);

  // Optional Screen Flow skeletons when explicitly requested via `--types flows`
  if (options.types?.includes('flows')) {
    try {
      const conn = await getAdminConnection();
      const registry = await loadRegistryForGenerators(conn);
      const licensedByProfile = await buildLicensedNamespacesByProfile(conn, allPersonas, registry);
      const legacyCtx: GeneratorContext = { conn, licensedByProfile, registry };
      written.push(...generateFlowSkeletons(metadata, { ctx: legacyCtx }));
    } catch (err) {
      console.warn(`Could not generate flow skeletons: ${err}`);
    }
  }

  console.log('\n--- Generated Baseline Summary ---\n');
  console.log(formatDryRunTable(suites));
  console.log(`\nGeneration complete: ${written.length} file(s) written to tests/generated/.`);
}

if (require.main === module) {
  main().catch((err) => {
    console.error('Generation failed:', err);
    process.exit(1);
  });
}
