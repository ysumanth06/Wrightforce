import {
  buildStableTestId,
  getObjectPermissionForPersona,
  isComponentTestableForPersona,
  tsQuote,
  type BaselineContext,
  type GeneratedSuite,
  type GeneratedTestMeta,
  type LicenseSkipEntry,
} from './baseline-context';
import { emitPersonaScopeGuard, emitSpecHeader, formatTestTitle } from './spec-emitter';

/**
 * 3.4 Record types (`recordtype`) pure generator.
 * Expected = `recordTypeInfos` with `available: true` from persona's describe, excluding master.
 * One `assertRecordTypeOptions` test per persona and object (`contains` = available, `excludes` = unavailable active RTs).
 */
export function generateRecordTypeBaseline(
  objectName: string,
  ctx: BaselineContext,
): GeneratedSuite | null {
  const tests: GeneratedTestMeta[] = [];
  const skippedByLicense: LicenseSkipEntry[] = [];
  const notes: string[] = [];

  // Collect all active non-master record type labels across all personas for this object
  const allActiveRtLabels = new Set<string>();
  for (const p of ctx.personas) {
    const desc = ctx.describeAsPersona[p.name]?.[objectName];
    for (const rt of desc?.recordTypeInfos || []) {
      if (!rt.master && rt.active !== false) {
        allActiveRtLabels.add(rt.name);
      }
    }
  }

  if (allActiveRtLabels.size === 0) return null;

  const imports = [
    `import { test } from '../../fixtures/sf-fixtures';`,
    `import { ListViewPage } from '../../page-objects/ListViewPage';`,
    `import { assertRecordTypeOptions } from '../../utils/baseline-assertions';`,
  ];
  const lines = emitSpecHeader(objectName, 'Record Types Baseline Coverage', imports, ctx);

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

    const desc = ctx.describeAsPersona[persona.name]?.[objectName];
    const objPerm = getObjectPermissionForPersona(ctx, persona.name, objectName);
    const canCreate = objPerm ? objPerm.PermissionsCreate : Boolean(desc?.createable);
    if (!desc || !canCreate) continue;

    const availableLabels = (desc.recordTypeInfos || [])
      .filter((rt) => !rt.master && rt.available && rt.active !== false)
      .map((rt) => rt.name)
      .sort();

    if (availableLabels.length === 0) continue;

    const availableSet = new Set(availableLabels);
    const excludedLabels = [...allActiveRtLabels].filter((lbl) => !availableSet.has(lbl)).sort();

    const id = buildStableTestId(objectName, 'RECORDTYPE', persona.name, 1);
    const tags = ['baseline', 'recordtype', excludedLabels.length > 0 ? 'negative' : 'positive'];
    const fullTitle = formatTestTitle(
      id,
      `Record type options (${availableLabels.length} available, ${excludedLabels.length} excluded)`,
      tags,
    );
    tests.push({ id, title: fullTitle, persona: persona.name, objectName, type: 'recordtype', tags });

    const containsArr = availableLabels.map(tsQuote).join(', ');
    const excludesArr = excludedLabels.map(tsQuote).join(', ');

    lines.push(`test.describe(${tsQuote(`${objectName} - Record Types - ${persona.name}`)}, () => {`);
    lines.push(...emitPersonaScopeGuard(persona.name));
    lines.push(`  test(${tsQuote(fullTitle)}, async ({ sfPage }) => {`);
    lines.push(`    await sfPage.openObjectHome(${tsQuote(objectName)});`);
    lines.push(`    const listPage = new ListViewPage(sfPage.page);`);
    lines.push(`    await listPage.clickNewButton();`);
    lines.push(
      `    await assertRecordTypeOptions(sfPage.page, { contains: [${containsArr}], excludes: [${excludesArr}] });`,
    );
    lines.push(`  });`);
    lines.push(`});`);
    lines.push('');
  }

  if (tests.length === 0) return null;

  return {
    fileName: `${objectName}-recordtypes.spec.ts`,
    objectName,
    type: 'recordtype',
    tests,
    skippedByLicense,
    truncatedFields: [],
    notes,
    content: lines.join('\n'),
  };
}
