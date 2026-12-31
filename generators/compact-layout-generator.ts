import {
  buildStableTestId,
  getFirstCreateablePersona,
  getObjectPermissionForPersona,
  isComponentTestableForPersona,
  resolveFieldLabel,
  tsQuote,
  type BaselineContext,
  type GeneratedSuite,
  type GeneratedTestMeta,
  type LicenseSkipEntry,
} from './baseline-context';
import {
  emitPersonaScopeGuard,
  emitSeededRecordHooks,
  emitSpecHeader,
  formatTestTitle,
} from './spec-emitter';

/**
 * 3.9 Compact layout (`compact`) pure generator.
 * Uses primary compact layout field API names filtered to fields each persona can read,
 * asserting them in the highlights panel via `assertHighlightsFields`.
 */
export function generateCompactLayoutBaseline(
  objectName: string,
  ctx: BaselineContext,
): GeneratedSuite | null {
  const tests: GeneratedTestMeta[] = [];
  const skippedByLicense: LicenseSkipEntry[] = [];
  const notes: string[] = [];

  const seeder = getFirstCreateablePersona(objectName, ctx);
  const compactApiNames = ctx.compactLayouts[objectName] || [];
  if (!seeder || compactApiNames.length === 0) return null;

  const imports = [
    `import { test } from '../../fixtures/sf-fixtures';`,
    `import { RecordPage } from '../../page-objects/RecordPage';`,
    `import { assertHighlightsFields } from '../../utils/baseline-assertions';`,
    `import { getOrSeedRecord } from '../../utils/seeded-registry';`,
  ];

  const lines = emitSpecHeader(objectName, 'Compact Layout / Highlights Panel Baseline Coverage', imports, ctx);
  lines.push(...emitSeededRecordHooks({ objectName, seedingPersonaName: seeder.name }));

  for (const persona of ctx.personas) {
    const lic = isComponentTestableForPersona(
      objectName,
      persona.name,
      ctx.namespaces,
      ctx.licensedNamespaces,
    );
    if (!lic.testable) {
      if (lic.skipEntry) skippedByLicense.push(lic.skipEntry);
      continue;
    }

    const perms = getObjectPermissionForPersona(ctx, persona.name, objectName);
    const desc = ctx.describeAsPersona[persona.name]?.[objectName];
    const canRead = perms ? perms.PermissionsRead : Boolean(desc?.queryable);
    if (!canRead || !desc) continue;

    const readableFieldMap = new Map(desc.fields.map((f) => [f.name, f.label]));
    const expectedLabels: string[] = [];
    for (const apiName of compactApiNames) {
      const fLic = isComponentTestableForPersona(
        apiName,
        persona.name,
        ctx.namespaces,
        ctx.licensedNamespaces,
      );
      if (!fLic.testable) {
        if (fLic.skipEntry) skippedByLicense.push(fLic.skipEntry);
        continue;
      }
      if (readableFieldMap.has(apiName)) {
        const lbl = resolveFieldLabel(ctx, objectName, apiName, persona.name);
        if (lbl) expectedLabels.push(lbl);
      }
    }

    if (expectedLabels.length === 0) continue;

    const id = buildStableTestId(objectName, 'COMPACT', persona.name, 1);
    const tags = ['baseline', 'compact', 'positive'];
    const fullTitle = formatTestTitle(id, `Highlights panel displays compact layout fields (${expectedLabels.length})`, tags);
    tests.push({ id, title: fullTitle, persona: persona.name, objectName, type: 'compact', tags });

    const containsArr = expectedLabels.map(tsQuote).join(', ');
    lines.push(`test.describe(${tsQuote(`${objectName} - Compact Layout - ${persona.name}`)}, () => {`);
    lines.push(...emitPersonaScopeGuard(persona.name));
    lines.push(`  test(${tsQuote(fullTitle)}, async ({ sfPage }) => {`);
    lines.push(`    await sfPage.openRecord(${tsQuote(objectName)}, seededRecordId);`);
    lines.push(`    const recordPage = new RecordPage(sfPage.page);`);
    lines.push(`    await assertHighlightsFields(recordPage, [${containsArr}]);`);
    lines.push(`  });`);
    lines.push(`});`);
    lines.push('');
  }

  if (tests.length === 0) return null;

  return {
    fileName: `${objectName}-compact-layout.spec.ts`,
    objectName,
    type: 'compact',
    tests,
    skippedByLicense,
    truncatedFields: [],
    notes,
    content: lines.join('\n'),
  };
}
