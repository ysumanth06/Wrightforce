import {
  buildStableTestId,
  getObjectPermissionForPersona,
  isComponentTestableForPersona,
  isDependentPicklistValueValid,
  layoutKey,
  resolveFieldLabel,
  tsQuote,
  type BaselineContext,
  type GeneratedSuite,
  type GeneratedTestMeta,
  type LicenseSkipEntry,
} from './baseline-context';
import { emitPersonaScopeGuard, emitSpecHeader, formatTestTitle } from './spec-emitter';

/**
 * 3.3 Picklists (`picklist`) pure generator.
 * - Uses per-persona, per-record-type UI API values (`picklistsByPersonaRt`).
 * - Generates one `assertPicklistOptions` test per picklist field on layout (`contains` = active, `excludes` = inactive).
 * - For dependent picklists (`controllerName` set), decodes dependency map for up to 3 controlling values
 *   and generates `assertDependentPicklist`.
 * - Opens new mode with recordTypeId, asserts, and cancels — never saves records.
 */
export function generatePicklistBaseline(
  objectName: string,
  ctx: BaselineContext,
): GeneratedSuite | null {
  const tests: GeneratedTestMeta[] = [];
  const skippedByLicense: LicenseSkipEntry[] = [];
  const notes: string[] = [];

  const imports = [
    `import { test } from '../../fixtures/sf-fixtures';`,
    `import { RecordPage } from '../../page-objects/RecordPage';`,
    `import { assertPicklistOptions, assertDependentPicklist } from '../../utils/baseline-assertions';`,
  ];
  const lines = emitSpecHeader(objectName, 'Picklists & Dependent Picklists Baseline Coverage', imports, ctx);

  for (const persona of ctx.personas) {
    const objLic = isComponentTestableForPersona(
      objectName,
      persona.name,
      ctx.namespaces,
      ctx.licensedNamespaces,
    );
    if (!objLic.testable) {
      if (objLic.skipEntry) skippedByLicense.push(objLic.skipEntry);
      continue;
    }

    const desc = ctx.describeAsPersona[persona.name]?.[objectName];
    const objPerm = getObjectPermissionForPersona(ctx, persona.name, objectName);
    const canCreate = objPerm ? objPerm.PermissionsCreate : Boolean(desc?.createable);
    if (!desc || !canCreate) continue;

    const availableRts = (desc.recordTypeInfos || []).filter((rt) => !rt.master && rt.available);
    const rtTargets =
      availableRts.length > 0
        ? availableRts.map((rt) => ({ id: rt.recordTypeId, name: rt.name, passRtParam: true }))
        : [{ id: 'master', name: 'Master', passRtParam: false }];

    const personaLines: string[] = [];
    let seq = 0;
    const nextId = () => buildStableTestId(objectName, 'PICKLIST', persona.name, ++seq);

    for (const rt of rtTargets) {
      const layout =
        ctx.layoutFields[layoutKey(persona.name, objectName, rt.id)] ||
        ctx.layoutFields[layoutKey(persona.name, objectName, 'master')];
      const layoutFieldSet = new Set(layout ? layout.fieldApiNames : desc.fields.map((f) => f.name));
      const uiApiPicklists = ctx.picklistsByPersonaRt[layoutKey(persona.name, objectName, rt.id)] || {};

      const picklistFields = desc.fields
        .filter((f) => (f.type === 'picklist' || f.type === 'multipicklist') && layoutFieldSet.has(f.name))
        .sort((a, b) => a.label.localeCompare(b.label));

      for (const field of picklistFields) {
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

        const uiField = uiApiPicklists[field.name];
        const activeLabels = uiField
          ? uiField.values.map((v) => v.label)
          : (field.picklistValues || []).filter((v) => v.active).map((v) => v.label || v.value);

        const activeSet = new Set(activeLabels);
        const inactiveLabels = (field.picklistValues || [])
          .filter((v) => !v.active || !activeSet.has(v.label || v.value))
          .map((v) => v.label || v.value);

        if (activeLabels.length === 0 && inactiveLabels.length === 0) continue;

        // Standard picklist options test
        {
          const id = nextId();
          const tags = ['baseline', 'picklist', 'positive'];
          const fullTitle = formatTestTitle(
            id,
            `Picklist "${field.label}" (${rt.name})`,
            tags,
          );
          tests.push({ id, title: fullTitle, persona: persona.name, objectName, type: 'picklist', tags });

          const openCall = rt.passRtParam
            ? `await sfPage.openNewRecord(${tsQuote(objectName)}, ${tsQuote(rt.id)});`
            : `await sfPage.openNewRecord(${tsQuote(objectName)});`;
          const containsArr = activeLabels.map(tsQuote).join(', ');
          const excludesArr = inactiveLabels.map(tsQuote).join(', ');

          personaLines.push(`  test(${tsQuote(fullTitle)}, async ({ sfPage }) => {`);
          personaLines.push(`    ${openCall}`);
          personaLines.push(`    const recordPage = new RecordPage(sfPage.page);`);
          personaLines.push(
            `    await assertPicklistOptions(recordPage, ${tsQuote(field.label)}, { contains: [${containsArr}], excludes: [${excludesArr}] });`,
          );
          personaLines.push(`    await recordPage.clickCancel();`);
          personaLines.push(`  });`);
          personaLines.push('');
        }

        // Dependent picklist tests (up to 3 controlling values)
        if (field.controllerName && uiField && Object.keys(uiField.controllerValues).length > 0) {
          const controllerLabel =
            resolveFieldLabel(ctx, objectName, field.controllerName, persona.name) ||
            field.controllerName;
          const controllerEntries = Object.entries(uiField.controllerValues).slice(0, 3);
          const allDepLabels = uiField.values.map((v) => v.label);

          for (const [controllerValue, controllerIndex] of controllerEntries) {
            const expectedDeps = uiField.values
              .filter((v) => isDependentPicklistValueValid(v, controllerIndex))
              .map((v) => v.label);
            const expectedSet = new Set(expectedDeps);
            const excludedDeps = allDepLabels.filter((lbl) => !expectedSet.has(lbl));

            const id = nextId();
            const tags = ['baseline', 'picklist', 'positive'];
            const fullTitle = formatTestTitle(
              id,
              `Dependent picklist "${field.label}" when "${controllerLabel}"="${controllerValue}" (${rt.name})`,
              tags,
            );
            tests.push({ id, title: fullTitle, persona: persona.name, objectName, type: 'picklist', tags });

            const openCall = rt.passRtParam
              ? `await sfPage.openNewRecord(${tsQuote(objectName)}, ${tsQuote(rt.id)});`
              : `await sfPage.openNewRecord(${tsQuote(objectName)});`;
            const containsArr = expectedDeps.map(tsQuote).join(', ');
            const excludesArr = excludedDeps.map(tsQuote).join(', ');

            personaLines.push(`  test(${tsQuote(fullTitle)}, async ({ sfPage }) => {`);
            personaLines.push(`    ${openCall}`);
            personaLines.push(`    const recordPage = new RecordPage(sfPage.page);`);
            personaLines.push(
              `    await assertDependentPicklist(recordPage, { controller: ${tsQuote(controllerLabel)}, controllerValue: ${tsQuote(controllerValue)}, target: ${tsQuote(field.label)}, contains: [${containsArr}], excludes: [${excludesArr}] });`,
            );
            personaLines.push(`    await recordPage.clickCancel();`);
            personaLines.push(`  });`);
            personaLines.push('');
          }
        }
      }
    }

    if (personaLines.length > 0) {
      lines.push(`test.describe(${tsQuote(`${objectName} - Picklists - ${persona.name}`)}, () => {`);
      lines.push(...emitPersonaScopeGuard(persona.name));
      lines.push(...personaLines);
      lines.push(`});`);
      lines.push('');
    }
  }

  if (tests.length === 0) return null;

  return {
    fileName: `${objectName}-picklists.spec.ts`,
    objectName,
    type: 'picklist',
    tests,
    skippedByLicense,
    truncatedFields: [],
    notes,
    content: lines.join('\n'),
  };
}
