import * as path from 'path';
import * as fs from 'fs';
import { getQaDefaultObjects, getQaWorkers } from '../utils/qa-config';

const PROJECT_DIR = path.resolve(__dirname, '..');
const TESTS_DIR = path.join(PROJECT_DIR, 'tests');
const GENERATED_DIR = path.join(TESTS_DIR, 'generated');
const CUSTOM_DIR = path.join(TESTS_DIR, 'custom');
const CACHE_DIR = path.join(PROJECT_DIR, 'metadata-cache');
const JSON_RESULTS_FILE = path.join(PROJECT_DIR, 'test-results', 'playwright-results.json');

export interface StatsFileInput {
  filePath: string;
  suiteType: 'baseline' | 'custom';
  content: string;
}

export interface SuiteStatsResult {
  filesBySuiteType: { baseline: number; custom: number };
  testsBySuiteType: { baseline: number; custom: number };
  byObject: Record<string, number>;
  byPersona: Record<string, number>;
  byTag: Record<string, number>;
  byAction: Record<string, number>;
  objectsWithoutBaseline: string[];
  unreferencedScreenFlows: Array<{ apiName: string; label: string }>;
  softOrDynamicFormsTests: number;
  totalTests: number;
  avgSecondsPerTest: number;
  estimatedSecondsSingleWorker: number;
  estimatedSecondsMultiWorker: number;
  workers: number;
}

const KNOWN_ACTIONS = [
  'assertRecordAccessible',
  'assertButtonVisible',
  'assertFieldsVisible',
  'assertPicklistOptions',
  'assertDependentPicklist',
  'assertRecordTypeOptions',
  'assertTabAvailable',
  'assertRelatedLists',
  'assertHelpText',
  'assertHelpTexts',
  'assertDefaultValue',
  'assertDefaultValues',
  'assertHighlightsFields',
  'assertFieldMaxLength',
  'isFieldEditable',
  'isFieldRequired',
  'launchFlow',
] as const;

export function extractAverageDurationSeconds(playwrightJson: unknown): number | null {
  if (!playwrightJson || typeof playwrightJson !== 'object') return null;
  const durationsMs: number[] = [];

  const walk = (suite: any) => {
    if (!suite || typeof suite !== 'object') return;
    for (const spec of suite.specs || []) {
      for (const t of spec.tests || []) {
        for (const r of t.results || []) {
          if (typeof r.duration === 'number' && r.duration > 0) {
            durationsMs.push(r.duration);
          }
        }
      }
    }
    for (const child of suite.suites || []) walk(child);
  };

  for (const s of (playwrightJson as any).suites || []) walk(s);
  if (durationsMs.length === 0) return null;
  const avgMs = durationsMs.reduce((a, b) => a + b, 0) / durationsMs.length;
  return Number((avgMs / 1000).toFixed(2));
}

/**
 * Pure stats calculator for unit testing and CLI reporting.
 */
export function computeSuiteStats(options: {
  files: readonly StatsFileInput[];
  domainObjects: readonly string[];
  activeScreenFlows?: ReadonlyArray<{ ApiName: string; Label: string; ProcessType: string }>;
  playwrightResultsJson?: unknown;
  workers?: number;
}): SuiteStatsResult {
  const filesBySuiteType = { baseline: 0, custom: 0 };
  const testsBySuiteType = { baseline: 0, custom: 0 };
  const byObject: Record<string, number> = {};
  const byPersona: Record<string, number> = {};
  const byTag: Record<string, number> = {};
  const byAction: Record<string, number> = {};
  const objectsWithBaseline = new Set<string>();
  const referencedFlows = new Set<string>();
  let softOrDynamicFormsTests = 0;

  const inc = (map: Record<string, number>, key: string, n = 1) => {
    map[key] = (map[key] || 0) + n;
  };

  for (const f of options.files) {
    filesBySuiteType[f.suiteType]++;
    const base = path.basename(f.filePath);
    const objMatch = base.match(
      /^([A-Za-z0-9_]+)-(?:crud|fields|actions|recordtypes|picklists|related-lists|compact-layout|helptext|default-values|edge-cases|sharing|vr)\.spec\.ts$/,
    );
    const fileObject = objMatch ? objMatch[1] : undefined;
    if (f.suiteType === 'baseline' && fileObject) {
      objectsWithBaseline.add(fileObject);
    }

    let currentPersona: string | undefined;
    const lines = f.content.split(/\r?\n/);

    for (const line of lines) {
      const scopeMatch = line.match(/testInfo\.project\.name\s*!==\s*['"]([^'"]+)['"]/);
      if (scopeMatch) currentPersona = scopeMatch[1];

      const testMatch = line.match(/\btest\(\s*(?:'((?:\\'|[^'])*)'|"((?:\\"|[^"])*)")/);
      if (testMatch) {
        testsBySuiteType[f.suiteType]++;
        if (fileObject) inc(byObject, fileObject);
        if (currentPersona) inc(byPersona, currentPersona);

        const title = (testMatch[1] ?? testMatch[2] ?? '').replace(/\\'/g, "'").replace(/\\"/g, '"');
        const titleTags = title.match(/@[a-z0-9_-]+/gi) || [];
        // Also extract Playwright v1.42+ native `{ tag: ['@a', '@b'] }` or `{ tag: '@a' }` metadata
        const nativeTagBlock = line.match(/\{\s*tag\s*:\s*(\[[^\]]*\]|['"][^'"]+['"])\s*\}/);
        const nativeTags = nativeTagBlock ? nativeTagBlock[1].match(/@[a-z0-9_-]+/gi) || [] : [];
        const tags = [...new Set([...titleTags, ...nativeTags].map((t) => t.toLowerCase()))];
        let isSoftTagged = false;
        for (const norm of tags) {
          inc(byTag, norm);
          if (norm === '@soft' || norm === '@dynamic-forms-unverified') {
            isSoftTagged = true;
          }
        }
        if (isSoftTagged) softOrDynamicFormsTests++;
      }

      for (const action of KNOWN_ACTIONS) {
        if (line.includes(`${action}(`)) {
          inc(byAction, action);
        }
      }

      for (const m of line.matchAll(/launchFlow\(\s*['"]([A-Za-z0-9_]+)['"]/g)) {
        referencedFlows.add(m[1]);
      }
    }
  }

  const objectsWithoutBaseline = options.domainObjects.filter((obj) => !objectsWithBaseline.has(obj));

  const unreferencedScreenFlows = (options.activeScreenFlows || [])
    .filter((fl) => fl.ProcessType === 'Flow' && !referencedFlows.has(fl.ApiName))
    .map((fl) => ({ apiName: fl.ApiName, label: fl.Label }));

  const totalTests = testsBySuiteType.baseline + testsBySuiteType.custom;
  const avgSecondsPerTest = extractAverageDurationSeconds(options.playwrightResultsJson) ?? 5;
  const workers = Math.max(1, options.workers ?? 1);
  const estimatedSecondsSingleWorker = Math.ceil(totalTests * avgSecondsPerTest);
  const estimatedSecondsMultiWorker = Math.ceil(estimatedSecondsSingleWorker / workers);

  return {
    filesBySuiteType,
    testsBySuiteType,
    byObject,
    byPersona,
    byTag,
    byAction,
    objectsWithoutBaseline,
    unreferencedScreenFlows,
    softOrDynamicFormsTests,
    totalTests,
    avgSecondsPerTest,
    estimatedSecondsSingleWorker,
    estimatedSecondsMultiWorker,
    workers,
  };
}

function findSpecFiles(dir: string): string[] {
  const files: string[] = [];
  if (!fs.existsSync(dir)) return files;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === 'unit') continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      files.push(...findSpecFiles(full));
    } else if (entry.name.endsWith('.spec.ts')) {
      files.push(full);
    }
  }
  return files.sort();
}

function loadCachedFlows(): Array<{ ApiName: string; Label: string; ProcessType: string }> {
  if (!fs.existsSync(CACHE_DIR)) return [];
  const jsonFiles = fs
    .readdirSync(CACHE_DIR)
    .filter((f) => f.endsWith('.json') && !f.startsWith('effective-permissions-'))
    .map((f) => path.join(CACHE_DIR, f))
    .sort((a, b) => fs.statSync(b).mtimeMs - fs.statSync(a).mtimeMs);

  for (const file of jsonFiles) {
    try {
      const parsed = JSON.parse(fs.readFileSync(file, 'utf8'));
      if (Array.isArray(parsed.flows)) return parsed.flows;
    } catch {
      // skip invalid cache
    }
  }
  return [];
}

async function main(): Promise<void> {
  const files: StatsFileInput[] = [
    ...findSpecFiles(GENERATED_DIR).map((fp) => ({
      filePath: path.relative(PROJECT_DIR, fp),
      suiteType: 'baseline' as const,
      content: fs.readFileSync(fp, 'utf8'),
    })),
    ...findSpecFiles(CUSTOM_DIR).map((fp) => ({
      filePath: path.relative(PROJECT_DIR, fp),
      suiteType: 'custom' as const,
      content: fs.readFileSync(fp, 'utf8'),
    })),
  ];

  let resultsJson: unknown;
  if (fs.existsSync(JSON_RESULTS_FILE)) {
    try {
      resultsJson = JSON.parse(fs.readFileSync(JSON_RESULTS_FILE, 'utf8'));
    } catch {
      resultsJson = undefined;
    }
  }

  const stats = computeSuiteStats({
    files,
    domainObjects: getQaDefaultObjects(),
    activeScreenFlows: loadCachedFlows(),
    playwrightResultsJson: resultsJson,
    workers: getQaWorkers(),
  });

  console.log('╔══════════════════════════════════════════════════╗');
  console.log('║   SF QA Automation - Test Suite Statistics        ║');
  console.log('╚══════════════════════════════════════════════════╝\n');

  console.log('--- Suite Counts ---');
  console.log(`  Baseline (generated): ${stats.filesBySuiteType.baseline} files, ${stats.testsBySuiteType.baseline} tests`);
  console.log(`  Custom (stories):     ${stats.filesBySuiteType.custom} files, ${stats.testsBySuiteType.custom} tests`);
  console.log(`  Soft / Dynamic Forms: ${stats.softOrDynamicFormsTests} tests`);

  const printMap = (title: string, map: Record<string, number>) => {
    const entries = Object.entries(map).sort((a, b) => b[1] - a[1]);
    if (entries.length === 0) return;
    console.log(`\n--- ${title} ---`);
    for (const [k, v] of entries) console.log(`  ${k}: ${v}`);
  };

  printMap('By Object', stats.byObject);
  printMap('By Persona', stats.byPersona);
  printMap('By Tag', stats.byTag);
  printMap('By Action / Assertion Helper', stats.byAction);

  if (stats.objectsWithoutBaseline.length > 0) {
    console.log(`\n--- Objects Without Baseline File ---`);
    stats.objectsWithoutBaseline.forEach((o) => console.log(`  - ${o}`));
  }

  if (stats.unreferencedScreenFlows.length > 0) {
    console.log(`\n--- Active Screen Flows Without launchFlow Reference (${stats.unreferencedScreenFlows.length}) ---`);
    stats.unreferencedScreenFlows.slice(0, 20).forEach((fl) => console.log(`  - ${fl.label} (${fl.apiName})`));
  }

  console.log('\n--- Estimated Runtime ---');
  console.log(`  Basis: ${stats.avgSecondsPerTest}s / test (${resultsJson ? 'from last Playwright JSON results' : 'default 5s fallback'})`);
  console.log(`  1 worker:              ~${Math.ceil(stats.estimatedSecondsSingleWorker / 60)} min (${stats.estimatedSecondsSingleWorker}s)`);
  console.log(`  ${stats.workers} worker(s) (WORKERS): ~${Math.ceil(stats.estimatedSecondsMultiWorker / 60)} min (${stats.estimatedSecondsMultiWorker}s)`);
}

if (require.main === module) {
  main().catch((err) => {
    console.error('Stats failed:', err);
    process.exit(1);
  });
}
