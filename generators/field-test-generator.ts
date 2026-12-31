import {
  buildStableTestId,
  getFirstCreateablePersona,
  getObjectPermissionForPersona,
  isComponentTestableForPersona,
  layoutKey,
  prioritizeLayoutFields,
  resolveFieldLabel,
  tsQuote,
  type BaselineContext,
  type GeneratedSuite,
  type GeneratedTestMeta,
  type LicenseSkipEntry,
  type PersonaFieldDescribe,
} from './baseline-context';
import {
  emitPersonaScopeGuard,
  emitSeededRecordHooks,
  emitSpecHeader,
  formatTestTitle,
} from './spec-emitter';

/**
 * 3.2 Field-level security (`fls`) pure generator.
 * - Visible = readable in `describeAsPersona` (1.2) AND on persona's UI API layout (1.3), capped by 1.8.
 *   Checked in ONE `assertFieldsVisible(..., true)` test per persona per object.
 * - Hidden = not readable for persona AND on the layout for at least one other persona.
 *   Checked in ONE `assertFieldsVisible(..., false)` test per persona per object.
 * - Editable = open edit mode once, check `editable: true` and `editable: false` fields, then cancel.
 * - Required = `nillable: false` and `createable: true` (excluding boolean and auto-number) in new mode, cancel.
 */
export function generateFlsBaseline(
  objectName: string,
  ctx: BaselineContext,
): GeneratedSuite | null {
  const tests: GeneratedTestMeta[] = [];
  const skippedByLicense: LicenseSkipEntry[] = [];
  const truncatedFields: GeneratedSuite['truncatedFields'] = [];
  const notes: string[] = [];

  const seeder = getFirstCreateablePersona(objectName, ctx);
  const parsedDf = ctx.dynamicFormsLayouts?.[objectName];
  const hasParsedDynamicForms = Boolean(parsedDf?.isDynamicForms && parsedDf.allFieldApiNames.length > 0);
  const isDynamicForms = hasParsedDynamicForms || ctx.dynamicFormsObjects.includes(objectName);

  // Collect all fields appearing on ANY persona's layout (or parsed FlexiPage) for this object
  const fieldsOnAnyLayout = new Set<string>();
  if (hasParsedDynamicForms && parsedDf) {
    for (const api of parsedDf.unconditionalFieldApiNames) fieldsOnAnyLayout.add(api);
  } else {
    for (const p of ctx.personas) {
      const layout = ctx.layoutFields[layoutKey(p.name, objectName, 'master')];
      if (layout) {
        for (const api of layout.fieldApiNames) fieldsOnAnyLayout.add(api);
      }
    }
  }

  const imports = [
    `import { test, expect } from '../../fixtures/sf-fixtures';`,
    `import { RecordPage } from '../../page-objects/RecordPage';`,
    `import { assertFieldsVisible } from '../../utils/baseline-assertions';`,
  ];
  if (seeder) {
    imports.push(`import { getOrSeedRecord } from '../../utils/seeded-registry';`);
  }

  const lines = emitSpecHeader(objectName, 'Field-Level Security (FLS) Baseline Coverage', imports, ctx);
  if (seeder) {
    lines.push(...emitSeededRecordHooks({ objectName, seedingPersonaName: seeder.name }));
  }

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
    const canRead = objPerm ? objPerm.PermissionsRead : Boolean(desc?.queryable);
    const canEdit = objPerm ? objPerm.PermissionsEdit : Boolean(desc?.updateable);
    const canCreate = objPerm ? objPerm.PermissionsCreate : Boolean(desc?.createable);

    if (!desc || !canRead) continue;

    const layout = ctx.layoutFields[layoutKey(persona.name, objectName, 'master')];
    const layoutFieldSet = new Set(
      hasParsedDynamicForms && parsedDf
        ? parsedDf.unconditionalFieldApiNames
        : layout
          ? layout.fieldApiNames
          : desc.fields.map((f) => f.name),
    );
    const firstSection =
      hasParsedDynamicForms && parsedDf
        ? parsedDf.firstSectionFieldApiNames
        : layout?.firstSectionFieldApiNames || [];
    const uiRequiredSet = new Set(parsedDf?.uiRequiredFieldApiNames || []);
    const uiReadOnlySet = new Set(parsedDf?.uiReadOnlyFieldApiNames || []);

    // Filter readable layout fields by package licence
    const readableLayoutFields: PersonaFieldDescribe[] = [];
    for (const f of desc.fields) {
      if (!layoutFieldSet.has(f.name)) continue;
      const fLic = isComponentTestableForPersona(
        f.name,
        persona.name,
        ctx.namespaces,
        ctx.licensedNamespaces,
      );
      if (!fLic.testable) {
        if (fLic.skipEntry) skippedByLicense.push(fLic.skipEntry);
        continue;
      }
      readableLayoutFields.push(f);
    }

    const { selected: visibleFields, truncated } = prioritizeLayoutFields(
      readableLayoutFields,
      firstSection,
      ctx.limits.maxFields,
    );

    if (truncated.length > 0) {
      truncatedFields.push({
        persona: persona.name,
        objectName,
        kept: visibleFields.length,
        omitted: truncated.map((f) => f.name),
      });
    }

    // Hidden fields: NOT readable for this persona AND on layout for some other persona
    const readableNames = new Set(desc.fields.map((f) => f.name));
    const hiddenLabels: string[] = [];
    for (const apiName of [...fieldsOnAnyLayout].sort()) {
      if (readableNames.has(apiName)) continue;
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
      const label = resolveFieldLabel(ctx, objectName, apiName);
      if (label) hiddenLabels.push(label);
    }

    // Exclude OwnerId (edited via Change Owner action, defaulted on create) and compound address/location fields from inline form checks
    const isFormCheckable = (f: PersonaFieldDescribe) =>
      f.name !== 'OwnerId' && f.type !== 'address' && f.type !== 'location';

    const editableFields = visibleFields.filter(
      (f) => f.updateable && !uiReadOnlySet.has(f.name) && isFormCheckable(f),
    );
    const readOnlyFields = visibleFields.filter(
      (f) =>
        (!f.updateable || uiReadOnlySet.has(f.name)) &&
        !f.autoNumber &&
        f.name !== 'Id' &&
        isFormCheckable(f),
    );
    const requiredFields = visibleFields.filter(
      (f) =>
        ((!f.nillable && !f.defaultedOnCreate) || uiRequiredSet.has(f.name)) &&
        f.createable &&
        f.type !== 'boolean' &&
        !f.autoNumber &&
        isFormCheckable(f),
    );

    let seq = 0;
    const nextId = () => buildStableTestId(objectName, 'FLS', persona.name, ++seq);
    const dfTags = hasParsedDynamicForms
      ? ['dynamic-forms-parsed']
      : isDynamicForms
        ? ['dynamic-forms-unverified', 'soft']
        : [];
    const softUnverifiedDf = isDynamicForms && !hasParsedDynamicForms;

    lines.push(`test.describe(${tsQuote(`${objectName} - FLS - ${persona.name}`)}, () => {`);
    lines.push(...emitPersonaScopeGuard(persona.name));

    // 1. Positive visible fields (single batched soft test)
    // In Lightning View mode, compound sub-fields (e.g. BillingCity) render inside their parent compound label (Billing Address),
    // and CreatedDate/LastModifiedDate render inline inside the "Created By"/"Last Modified By" audit items.
    const viewVisibleFields = visibleFields.filter(
      (f) => !f.compoundFieldName && f.name !== 'CreatedDate' && f.name !== 'LastModifiedDate',
    );
    if (seeder && viewVisibleFields.length > 0) {
      const id = nextId();
      const tags = ['baseline', 'fls', 'positive', ...dfTags];
      const fullTitle = formatTestTitle(id, `Visible layout fields (${viewVisibleFields.length})`, tags);
      tests.push({
        id,
        title: fullTitle,
        persona: persona.name,
        objectName,
        type: 'fls',
        tags,
        soft: isDynamicForms || true,
      });

      const labelsList = viewVisibleFields.map((f) => tsQuote(f.label)).join(', ');
      lines.push(`  test(${tsQuote(fullTitle)}, async ({ sfPage }) => {`);
      lines.push(`    await sfPage.openRecord(${tsQuote(objectName)}, seededRecordId);`);
      lines.push(`    const recordPage = new RecordPage(sfPage.page);`);
      lines.push(
        `    await assertFieldsVisible(recordPage, [${labelsList}], true, { soft: ${String(softUnverifiedDf)}, objectName: ${tsQuote(objectName)} });`,
      );
      lines.push(`  });`);
      lines.push('');
    }

    // 2. Negative hidden fields (single batched soft test)
    if (seeder && hiddenLabels.length > 0) {
      const id = nextId();
      const tags = ['baseline', 'fls', 'negative', ...dfTags];
      const fullTitle = formatTestTitle(id, `Hidden FLS fields (${hiddenLabels.length})`, tags);
      tests.push({
        id,
        title: fullTitle,
        persona: persona.name,
        objectName,
        type: 'fls',
        tags,
        soft: isDynamicForms || true,
      });

      const labelsList = hiddenLabels.map((l) => tsQuote(l)).join(', ');
      lines.push(`  test(${tsQuote(fullTitle)}, async ({ sfPage }) => {`);
      lines.push(`    await sfPage.openRecord(${tsQuote(objectName)}, seededRecordId);`);
      lines.push(`    const recordPage = new RecordPage(sfPage.page);`);
      lines.push(
        `    await assertFieldsVisible(recordPage, [${labelsList}], false, { soft: ${String(softUnverifiedDf)} });`,
      );
      lines.push(`  });`);
      lines.push('');
    }

    // 3. Editable & Read-only fields in ONE edit session + clickCancel()
    if (seeder && canEdit && (editableFields.length > 0 || readOnlyFields.length > 0)) {
      const id = nextId();
      const tags = ['baseline', 'fls', 'positive', ...dfTags];
      const fullTitle = formatTestTitle(
        id,
        `Field editability (${editableFields.length} editable, ${readOnlyFields.length} read-only)`,
        tags,
      );
      tests.push({
        id,
        title: fullTitle,
        persona: persona.name,
        objectName,
        type: 'fls',
        tags,
        soft: isDynamicForms,
      });

      const assertExpr = isDynamicForms ? 'expect.soft' : 'expect.soft';
      lines.push(`  test(${tsQuote(fullTitle)}, async ({ sfPage }) => {`);
      lines.push(`    await sfPage.openRecord(${tsQuote(objectName)}, seededRecordId);`);
      lines.push(`    const recordPage = new RecordPage(sfPage.page);`);
      lines.push(`    await recordPage.clickEdit();`);
      for (const f of editableFields) {
        lines.push(
          `    ${assertExpr}(await recordPage.isFieldEditable(${tsQuote(f.label)}, { alreadyInEditMode: true }), ${tsQuote(`Field "${f.label}" should be editable`)}).toBe(true);`,
        );
      }
      for (const f of readOnlyFields) {
        lines.push(
          `    ${assertExpr}(await recordPage.isFieldEditable(${tsQuote(f.label)}, { alreadyInEditMode: true }), ${tsQuote(`Field "${f.label}" should be read-only`)}).toBe(false);`,
        );
      }
      lines.push(`    await recordPage.clickCancel();`);
      lines.push(`  });`);
      lines.push('');
    }

    // 4. Required fields in new mode + clickCancel()
    if (canCreate && requiredFields.length > 0) {
      const id = nextId();
      const tags = ['baseline', 'fls', 'positive', ...dfTags];
      const fullTitle = formatTestTitle(id, `Required fields on new form (${requiredFields.length})`, tags);
      tests.push({
        id,
        title: fullTitle,
        persona: persona.name,
        objectName,
        type: 'fls',
        tags,
        soft: isDynamicForms,
      });

      lines.push(`  test(${tsQuote(fullTitle)}, async ({ sfPage }) => {`);
      lines.push(`    await sfPage.openNewRecord(${tsQuote(objectName)});`);
      lines.push(`    const recordPage = new RecordPage(sfPage.page);`);
      for (const f of requiredFields) {
        lines.push(
          `    expect.soft(await recordPage.isFieldRequired(${tsQuote(f.label)}), ${tsQuote(`Field "${f.label}" should be required`)}).toBe(true);`,
        );
      }
      lines.push(`    await recordPage.clickCancel();`);
      lines.push(`  });`);
      lines.push('');
    }

    lines.push(`});`);
    lines.push('');
  }

  if (tests.length === 0) return null;

  return {
    fileName: `${objectName}-fields.spec.ts`,
    objectName,
    type: 'fls',
    tests,
    skippedByLicense,
    truncatedFields,
    notes,
    content: lines.join('\n'),
  };
}
