import {
  buildStableTestId,
  isComponentTestableForPersona,
  tsQuote,
  type BaselineContext,
  type GeneratedSuite,
  type GeneratedTestMeta,
  type LicenseSkipEntry,
} from './baseline-context';
import { emitPersonaScopeGuard, emitSpecHeader, formatTestTitle } from './spec-emitter';

/**
 * 3.6 Tabs (`tabs`) pure generator.
 * - Uses merged effective tab visibility (`effectiveTabVisibility`: Profile + PermissionSetTabSetting).
 * - Restricts to tabs for in-scope objects + configured custom tabs (`ctx.customTabs`).
 * - Uses real tab labels from `TabDefinition` (1.7), skips packaged tabs without a licence (1.5).
 * - One `assertTabAvailable` test per tab.
 */
export function generateTabsBaseline(ctx: BaselineContext): GeneratedSuite | null {
  const tests: GeneratedTestMeta[] = [];
  const skippedByLicense: LicenseSkipEntry[] = [];
  const notes: string[] = [];

  const inScopeObjects = new Set(ctx.objects.map((o) => o.toLowerCase()));
  const customTabSet = new Set(ctx.customTabs.map((t) => t.toLowerCase()));

  // Determine in-scope tab API names from TabDefinition + effectiveTabVisibility
  const scopedTabNames = new Set<string>();
  for (const [tabName, info] of Object.entries(ctx.labels.tabs)) {
    const objMatch = info.sobjectName && inScopeObjects.has(info.sobjectName.toLowerCase());
    const stdMatch =
      tabName.startsWith('standard-') &&
      inScopeObjects.has(tabName.slice('standard-'.length).toLowerCase());
    const customMatch = customTabSet.has(tabName.toLowerCase());
    if (objMatch || stdMatch || customMatch) {
      scopedTabNames.add(tabName);
    }
  }
  for (const custom of ctx.customTabs) {
    scopedTabNames.add(custom);
  }

  // Also include any effectiveTabVisibility entries whose name matches standard-<inScopeObj>
  for (const visMap of Object.values(ctx.effectiveTabVisibility)) {
    for (const tabName of Object.keys(visMap)) {
      const stripped = tabName.startsWith('standard-') ? tabName.slice('standard-'.length) : tabName;
      if (inScopeObjects.has(stripped.toLowerCase()) || customTabSet.has(tabName.toLowerCase())) {
        scopedTabNames.add(tabName);
      }
    }
  }

  const sortedTabNames = [...scopedTabNames].sort();
  if (sortedTabNames.length === 0) return null;

  const imports = [
    `import { test } from '../../fixtures/sf-fixtures';`,
    `import { AppNavigation } from '../../page-objects/AppNavigation';`,
    `import { assertTabAvailable } from '../../utils/baseline-assertions';`,
  ];
  const lines = emitSpecHeader('Org', 'Tabs Visibility Baseline Coverage', imports, ctx);

  for (const persona of ctx.personas) {
    const visMap = ctx.effectiveTabVisibility[persona.name];
    if (!visMap) continue;

    const personaLines: string[] = [];
    let seq = 0;
    const nextId = () => buildStableTestId('Org', 'TABS', persona.name, ++seq);

    for (const tabName of sortedTabNames) {
      const lic = isComponentTestableForPersona(
        tabName,
        persona.name,
        ctx.namespaces,
        ctx.licensedNamespaces,
      );
      if (!lic.testable) {
        if (lic.skipEntry) skippedByLicense.push(lic.skipEntry);
        continue;
      }

      const visibility = visMap[tabName];
      if (!visibility) continue;

      const tabLabel = ctx.labels.tabs[tabName]?.label;
      if (!tabLabel) {
        notes.push(`Skipped tab "${tabName}" for ${persona.name}: no TabDefinition label resolved.`);
        continue;
      }

      const expected = visibility === 'Available';
      const id = nextId();
      const tags = ['baseline', 'tabs', expected ? 'positive' : 'negative'];
      const fullTitle = formatTestTitle(
        id,
        `Tab "${tabLabel}" ${expected ? 'available' : 'hidden'} in App Launcher`,
        tags,
      );
      tests.push({ id, title: fullTitle, persona: persona.name, objectName: 'Org', type: 'tabs', tags });

      personaLines.push(`  test(${tsQuote(fullTitle)}, async ({ sfPage }) => {`);
      personaLines.push(`    const nav = new AppNavigation(sfPage.page);`);
      personaLines.push(`    await assertTabAvailable(nav, ${tsQuote(tabLabel)}, ${String(expected)});`);
      personaLines.push(`  });`);
      personaLines.push('');
    }

    if (personaLines.length > 0) {
      lines.push(`test.describe(${tsQuote(`Tabs - ${persona.name}`)}, () => {`);
      lines.push(...emitPersonaScopeGuard(persona.name));
      lines.push(...personaLines);
      lines.push(`});`);
      lines.push('');
    }
  }

  if (tests.length === 0) return null;

  return {
    fileName: 'tabs-visibility.spec.ts',
    objectName: 'Org',
    type: 'tabs',
    tests,
    skippedByLicense,
    truncatedFields: [],
    notes,
    content: lines.join('\n'),
  };
}
