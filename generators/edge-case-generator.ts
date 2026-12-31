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
import { emitPersonaScopeGuard, emitSpecHeader, formatTestTitle } from './spec-emitter';

/**
 * 3.11 Field edge cases (`edge`) pure generator.
 * Runs as the first UI-capable persona that can create the object:
 * - Up to 3 updateable text fields on the layout with `length >= 10`: `assertFieldMaxLength`.
 * - Email fields on the layout: fill `not-an-email`, click Save, assert configurable invalid-email
 *   error message, then `clickCancel()`. (Data is invalid so no record is created.)
 */
export function generateEdgeCasesBaseline(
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

  const licensedLayoutFields = desc.fields
    .filter((f) => layoutSet.has(f.name) && f.updateable && f.createable)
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

  const textFields = licensedLayoutFields
    .filter((f) => f.type === 'string' && typeof f.length === 'number' && f.length >= 10)
    .slice(0, 3);

  const emailFields = licensedLayoutFields.filter((f) => f.type === 'email');

  if (textFields.length === 0 && emailFields.length === 0) return null;

  const imports = [
    `import { test, expect } from '../../fixtures/sf-fixtures';`,
    `import { RecordPage } from '../../page-objects/RecordPage';`,
    `import { assertFieldMaxLength } from '../../utils/baseline-assertions';`,
  ];

  const lines = emitSpecHeader(objectName, 'Field Edge Cases Baseline Coverage', imports, ctx);
  lines.push(`test.describe(${tsQuote(`${objectName} - Field Edge Cases - ${persona.name}`)}, () => {`);
  lines.push(...emitPersonaScopeGuard(persona.name));

  let seq = 0;
  const nextId = () => buildStableTestId(objectName, 'EDGE', persona.name, ++seq);

  for (const field of textFields) {
    const maxLen = field.length!;
    const id = nextId();
    const tags = ['baseline', 'edge', 'negative'];
    const fullTitle = formatTestTitle(id, `Max length (${maxLen}) enforced on "${field.label}"`, tags);
    tests.push({ id, title: fullTitle, persona: persona.name, objectName, type: 'edge', tags });

    lines.push(`  test(${tsQuote(fullTitle)}, async ({ sfPage }) => {`);
    lines.push(`    await sfPage.openNewRecord(${tsQuote(objectName)});`);
    lines.push(`    const recordPage = new RecordPage(sfPage.page);`);
    lines.push(`    await assertFieldMaxLength(recordPage, sfPage.page, ${tsQuote(field.label)}, ${maxLen});`);
    lines.push(`  });`);
    lines.push('');
  }

  const emailErrorPattern = ctx.invalidEmailErrorPattern || 'valid email address';
  for (const emailField of emailFields) {
    const id = nextId();
    const tags = ['baseline', 'edge', 'negative'];
    const fullTitle = formatTestTitle(id, `Invalid email rejected on "${emailField.label}"`, tags);
    tests.push({ id, title: fullTitle, persona: persona.name, objectName, type: 'edge', tags });

    lines.push(`  test(${tsQuote(fullTitle)}, async ({ sfPage }) => {`);
    lines.push(`    await sfPage.openNewRecord(${tsQuote(objectName)});`);
    lines.push(`    const recordPage = new RecordPage(sfPage.page);`);
    lines.push(`    await recordPage.fillField(${tsQuote(emailField.label)}, 'not-an-email');`);
    lines.push(`    await recordPage.clickSave();`);
    lines.push(`    const errors = (await recordPage.getAllErrorMessages()).join(' ') || (await recordPage.getErrorMessage());`);
    lines.push(`    expect(errors.toLowerCase()).toContain(${tsQuote(emailErrorPattern.toLowerCase())});`);
    lines.push(`    await recordPage.clickCancel();`);
    lines.push(`  });`);
    lines.push('');
  }

  lines.push(`});`);
  lines.push('');

  return {
    fileName: `${objectName}-edge-cases.spec.ts`,
    objectName,
    type: 'edge',
    tests,
    skippedByLicense,
    truncatedFields: [],
    notes,
    content: lines.join('\n'),
  };
}
