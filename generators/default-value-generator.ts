import {
  buildStableTestId,
  extractPlainLiteralDefault,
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
 * 3.8 Default values (`defaults`) pure generator.
 * Persona-independent: runs as the first UI-capable persona that can create the object.
 * Every field on the layout with a literal `defaultValue` (or plain literal formula) gets an
 * `assertDefaultValue` check in new mode, followed by `clickCancel()`.
 */
export function generateDefaultsBaseline(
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

  const fieldsWithDefaults: Array<{ label: string; expected: string | boolean }> = [];
  for (const field of [...desc.fields].sort((a, b) => a.label.localeCompare(b.label))) {
    if (!layoutSet.has(field.name) || !field.createable) continue;
    const fLic = isComponentTestableForPersona(
      field.name,
      persona.name,
      ctx.namespaces,
      ctx.licensedNamespaces,
    );
    if (!fLic.testable) {
      if (fLic.skipEntry) skippedByLicense.push(fLic.skipEntry);
      continue;
    }

    const literal = extractPlainLiteralDefault(field);
    if (literal !== undefined) {
      fieldsWithDefaults.push({ label: field.label, expected: literal });
    }
  }

  if (fieldsWithDefaults.length === 0) return null;

  const imports = [
    `import { test } from '../../fixtures/sf-fixtures';`,
    `import { RecordPage } from '../../page-objects/RecordPage';`,
    `import { assertDefaultValues } from '../../utils/baseline-assertions';`,
  ];

  const lines = emitSpecHeader(objectName, 'Default Field Values Baseline Coverage', imports, ctx);
  lines.push(`test.describe(${tsQuote(`${objectName} - Default Values - ${persona.name}`)}, () => {`);
  lines.push(...emitPersonaScopeGuard(persona.name));

  const id = buildStableTestId(objectName, 'DEFAULTS', persona.name, 1);
  const tags = ['baseline', 'defaults', 'positive'];
  const fullTitle = formatTestTitle(
    id,
    `Default values on new form (${fieldsWithDefaults.length})`,
    tags,
  );
  tests.push({ id, title: fullTitle, persona: persona.name, objectName, type: 'defaults', tags, soft: true });

  lines.push(`  test(${tsQuote(fullTitle)}, async ({ sfPage }) => {`);
  lines.push(`    await sfPage.openNewRecord(${tsQuote(objectName)});`);
  lines.push(`    const recordPage = new RecordPage(sfPage.page);`);
  lines.push(`    await assertDefaultValues(recordPage, [`);
  for (const item of fieldsWithDefaults) {
    const expectedLiteral =
      typeof item.expected === 'boolean' ? String(item.expected) : tsQuote(item.expected);
    lines.push(`      { target: ${tsQuote(item.label)}, expected: ${expectedLiteral} },`);
  }
  lines.push(`    ]);`);
  lines.push(`    await recordPage.clickCancel();`);
  lines.push(`  });`);
  lines.push('');

  lines.push(`});`);
  lines.push('');

  return {
    fileName: `${objectName}-default-values.spec.ts`,
    objectName,
    type: 'defaults',
    tests,
    skippedByLicense,
    truncatedFields: [],
    notes,
    content: lines.join('\n'),
  };
}
