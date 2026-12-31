import {
  buildStableTestId,
  getFirstCreateablePersona,
  getObjectPermissionForPersona,
  isComponentTestableForPersona,
  layoutKey,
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
 * 3.7 Related lists (`relatedlists`) pure generator.
 * Expected related lists come from the persona's UI API layout response (`relatedLists[].label`).
 * Child objects the persona cannot read are placed in `excludes`.
 */
export function generateRelatedListsBaseline(
  objectName: string,
  ctx: BaselineContext,
): GeneratedSuite | null {
  const tests: GeneratedTestMeta[] = [];
  const skippedByLicense: LicenseSkipEntry[] = [];
  const notes: string[] = [];

  const seeder = getFirstCreateablePersona(objectName, ctx);
  if (!seeder) return null;

  // Lightning Experience replaces OpenActivity/ActivityHistory with Activity Timeline and omits classic AccountPartner card.
  const LIGHTNING_NON_CARD_CHILD_OBJECTS = new Set(['OpenActivity', 'ActivityHistory', 'AccountPartner', 'Partner']);

  // Union of all related lists across all personas/layouts for this object (to derive excludes)
  const allRelatedLists = new Map<string, string | undefined>();
  for (const [k, layout] of Object.entries(ctx.layoutFields)) {
    const [, obj] = k.split('|');
    if (obj !== objectName) continue;
    for (const rl of layout.relatedLists) {
      if (rl.childSObject && LIGHTNING_NON_CARD_CHILD_OBJECTS.has(rl.childSObject)) continue;
      if (!allRelatedLists.has(rl.label)) {
        allRelatedLists.set(rl.label, rl.childSObject);
      }
    }
  }

  if (allRelatedLists.size === 0) return null;

  const imports = [
    `import { test } from '../../fixtures/sf-fixtures';`,
    `import { RecordPage } from '../../page-objects/RecordPage';`,
    `import { assertRelatedLists } from '../../utils/baseline-assertions';`,
    `import { getOrSeedRecord } from '../../utils/seeded-registry';`,
  ];

  const lines = emitSpecHeader(objectName, 'Related Lists Baseline Coverage', imports, ctx);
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
    if (!canRead) continue;

    const layout = ctx.layoutFields[layoutKey(persona.name, objectName, 'master')];
    if (!layout) continue;

    const contains: string[] = [];
    const excludes: string[] = [];

    const layoutRlByLabel = new Map(layout.relatedLists.map((r) => [r.label, r.childSObject]));
    for (const [label, childObj] of [...allRelatedLists.entries()].sort((a, b) => a[0].localeCompare(b[0]))) {
      if (childObj) {
        const childLic = isComponentTestableForPersona(
          childObj,
          persona.name,
          ctx.namespaces,
          ctx.licensedNamespaces,
        );
        if (!childLic.testable) {
          if (childLic.skipEntry) skippedByLicense.push(childLic.skipEntry);
          continue;
        }
      }

      const childPerm = childObj ? getObjectPermissionForPersona(ctx, persona.name, childObj) : undefined;
      const childReadable = childPerm ? childPerm.PermissionsRead : true;

      if (!childReadable) {
        excludes.push(label);
      } else if (layoutRlByLabel.has(label)) {
        contains.push(label);
      }
    }

    if (contains.length === 0 && excludes.length === 0) continue;

    const id = buildStableTestId(objectName, 'RELATEDLISTS', persona.name, 1);
    const tags = ['baseline', 'relatedlists', excludes.length > 0 ? 'negative' : 'positive'];
    const fullTitle = formatTestTitle(
      id,
      `Related lists (${contains.length} visible, ${excludes.length} excluded)`,
      tags,
    );
    tests.push({ id, title: fullTitle, persona: persona.name, objectName, type: 'relatedlists', tags });

    const containsArr = contains.map(tsQuote).join(', ');
    const excludesArr = excludes.map(tsQuote).join(', ');

    lines.push(`test.describe(${tsQuote(`${objectName} - Related Lists - ${persona.name}`)}, () => {`);
    lines.push(...emitPersonaScopeGuard(persona.name));
    lines.push(`  test(${tsQuote(fullTitle)}, async ({ sfPage }) => {`);
    lines.push(`    await sfPage.openRecord(${tsQuote(objectName)}, seededRecordId);`);
    lines.push(`    const recordPage = new RecordPage(sfPage.page);`);
    lines.push(
      `    await assertRelatedLists(recordPage, { contains: [${containsArr}], excludes: [${excludesArr}] });`,
    );
    lines.push(`  });`);
    lines.push(`});`);
    lines.push('');
  }

  if (tests.length === 0) return null;

  return {
    fileName: `${objectName}-related-lists.spec.ts`,
    objectName,
    type: 'relatedlists',
    tests,
    skippedByLicense,
    truncatedFields: [],
    notes,
    content: lines.join('\n'),
  };
}
