import {
  buildStableTestId,
  getFirstCreateablePersona,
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
 * 3.8 Help text (`helptext`) pure generator.
 * Persona-independent: runs as the first UI-capable persona that can create the object.
 * Every field on the layout with `inlineHelpText` gets an `assertHelpText` check.
 */
export function generateHelptextBaseline(
  objectName: string,
  ctx: BaselineContext,
): GeneratedSuite | null {
  const tests: GeneratedTestMeta[] = [];
  const skippedByLicense: LicenseSkipEntry[] = [];
  const notes: string[] = [];

  const persona = getFirstCreateablePersona(objectName, ctx);
  if (!persona) return null;

  const objLic = isComponentTestableForPersona(
    objectName,
    persona.name,
    ctx.namespaces,
    ctx.licensedNamespaces,
  );
  if (!objLic.testable) {
    if (objLic.skipEntry) skippedByLicense.push(objLic.skipEntry);
    return null;
  }

  const desc = ctx.describeAsPersona[persona.name]?.[objectName];
  if (!desc) return null;

  const layout = ctx.layoutFields[layoutKey(persona.name, objectName, 'master')];
  const layoutSet = new Set(layout ? layout.fieldApiNames : desc.fields.map((f) => f.name));

  const fieldsWithHelp = desc.fields
    .filter((f) => layoutSet.has(f.name) && Boolean(f.inlineHelpText?.trim()))
    .filter((f) => {
      const fLic = isComponentTestableForPersona(
        f.name,
        persona.name,
        ctx.namespaces,
        ctx.licensedNamespaces,
      );
      if (!fLic.testable) {
        if (fLic.skipEntry) skippedByLicense.push(fLic.skipEntry);
        return false;
      }
      return true;
    })
    .sort((a, b) => a.label.localeCompare(b.label));

  if (fieldsWithHelp.length === 0) return null;

  const imports = [
    `import { test } from '../../fixtures/sf-fixtures';`,
    `import { RecordPage } from '../../page-objects/RecordPage';`,
    `import { assertHelpTexts } from '../../utils/baseline-assertions';`,
    `import { getOrSeedRecord } from '../../utils/seeded-registry';`,
  ];

  const lines = emitSpecHeader(objectName, 'Field Help Text Baseline Coverage', imports, ctx);
  lines.push(...emitSeededRecordHooks({ objectName, seedingPersonaName: persona.name }));
  lines.push(`test.describe(${tsQuote(`${objectName} - Help Text - ${persona.name}`)}, () => {`);
  lines.push(...emitPersonaScopeGuard(persona.name));

  const id = buildStableTestId(objectName, 'HELPTEXT', persona.name, 1);
  const tags = ['baseline', 'helptext', 'positive'];
  const fullTitle = formatTestTitle(
    id,
    `Help text rendered for layout fields (${fieldsWithHelp.length})`,
    tags,
  );
  tests.push({ id, title: fullTitle, persona: persona.name, objectName, type: 'helptext', tags, soft: true });

  lines.push(`  test(${tsQuote(fullTitle)}, async ({ sfPage }) => {`);
  lines.push(`    await sfPage.openRecord(${tsQuote(objectName)}, seededRecordId);`);
  lines.push(`    const recordPage = new RecordPage(sfPage.page);`);
  lines.push(`    await assertHelpTexts(recordPage, [`);
  for (const field of fieldsWithHelp) {
    const helpText = field.inlineHelpText!.trim();
    lines.push(`      { target: ${tsQuote(field.label)}, contains: ${tsQuote(helpText)} },`);
  }
  lines.push(`    ]);`);
  lines.push(`  });`);
  lines.push('');

  lines.push(`});`);
  lines.push('');

  return {
    fileName: `${objectName}-helptext.spec.ts`,
    objectName,
    type: 'helptext',
    tests,
    skippedByLicense,
    truncatedFields: [],
    notes,
    content: lines.join('\n'),
  };
}
