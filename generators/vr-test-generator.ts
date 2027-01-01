import {
  buildStableTestId,
  getObjectPermissionForPersona,
  isComponentTestableForPersona,
  layoutKey,
  resolveFieldLabel,
  tsQuote,
  type BaselineContext,
  type GeneratedSuite,
  type GeneratedTestMeta,
  type LicenseSkipEntry,
  type PersonaFieldDescribe,
} from './baseline-context';
import { emitPersonaScopeGuard, emitSpecHeader, formatTestTitle } from './spec-emitter';
import { parseVrFormula } from '../utils/vr-formula-parser';

function emitValidRequiredFieldStep(field: PersonaFieldDescribe): string | null {
  switch (field.type) {
    case 'picklist': {
      const firstActive = field.picklistValues?.find((pv) => pv.active);
      if (!firstActive) return null;
      return `    await recordPage.selectPicklist(${tsQuote(field.label)}, ${tsQuote(firstActive.label || firstActive.value)});`;
    }
    case 'date':
      return `    await recordPage.fillField(${tsQuote(field.label)}, '12/31/2030');`;
    case 'email':
      return `    await recordPage.fillField(${tsQuote(field.label)}, 'qa.vr@example.com');`;
    case 'int':
    case 'double':
    case 'currency':
    case 'percent':
      return `    await recordPage.fillField(${tsQuote(field.label)}, '10');`;
    case 'string':
    case 'textarea':
    case 'phone':
    case 'url':
      return `    await recordPage.fillField(${tsQuote(field.label)}, 'QA-VR-Probe');`;
    default:
      return null;
  }
}

/**
 * 3.12 Validation rules (`vr`) pure generator.
 * Keeps the VR test structure, applies effective persona permissions, skips personas
 * that cannot create the object, checks package licence, and cancels after error assertion.
 */
export function generateVrBaseline(
  objectName: string,
  ctx: BaselineContext,
): GeneratedSuite | null {
  const vrs = ctx.validationRules
    .filter((vr) => {
      const obj = vr.EntityDefinition?.QualifiedApiName || vr.EntityDefinitionId;
      return obj === objectName && vr.Active;
    })
    .sort((a, b) => a.ValidationName.localeCompare(b.ValidationName));

  if (vrs.length === 0) return null;

  const tests: GeneratedTestMeta[] = [];
  const skippedByLicense: LicenseSkipEntry[] = [];
  const notes: string[] = [];

  const imports = [
    `import { test, expect } from '../../fixtures/sf-fixtures';`,
    `import { RecordPage } from '../../page-objects/RecordPage';`,
    `import { getOrSeedRecord } from '../../utils/seeded-registry';`,
  ];

  const lines = emitSpecHeader(objectName, 'Validation Rules Baseline Coverage', imports, ctx);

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
    const canCreate = perms ? perms.PermissionsCreate : Boolean(desc?.createable);
    if (!canCreate) continue;

    let seq = 0;
    const nextId = () => buildStableTestId(objectName, 'VR', persona.name, ++seq);
    const personaLines: string[] = [];

    const layout = ctx.layoutFields[layoutKey(persona.name, objectName, 'master')];
    const layoutSet = layout ? new Set(layout.fieldApiNames.map((n) => n.toLowerCase())) : null;
    const fieldsByLowerName = new Map(
      (desc?.fields || []).map((f) => [f.name.toLowerCase(), f]),
    );

    for (const vr of vrs) {
      const parsed = parseVrFormula(vr.Metadata?.errorConditionFormula);
      const isEditMode = Boolean(parsed.isEditOnly);
      if (isEditMode) {
        notes.push(
          `Generated edit-mode VR "${vr.ValidationName}" on ${objectName}: opens seeded record and clicks Edit.`,
        );
      }
      const rtInfo = parsed.recordTypeName
        ? desc?.recordTypeInfos.find(
            (rt) =>
              rt.name.toLowerCase() === parsed.recordTypeName!.toLowerCase() ||
              rt.developerName.toLowerCase() === parsed.recordTypeName!.toLowerCase(),
          )
        : undefined;
      if (parsed.recordTypeName && rtInfo && !rtInfo.available) {
        continue;
      }

      const id = nextId();
      const tags = ['baseline', 'vr', 'negative'];
      const fullTitle = formatTestTitle(id, `VR "${vr.ValidationName}" blocks invalid save`, tags);
      tests.push({ id, title: fullTitle, persona: persona.name, objectName, type: 'vr', tags });

      const targetedLower = new Set<string>();
      const violatingSteps: string[] = [];

      for (const inp of parsed.inputs) {
        const lower = inp.fieldApiName.toLowerCase();
        const field = fieldsByLowerName.get(lower);
        if (layoutSet && !layoutSet.has(lower)) continue;
        if (field && (isEditMode ? !field.updateable : !field.createable)) continue;
        const label = field?.label || resolveFieldLabel(ctx, objectName, inp.fieldApiName, persona.name);
        if (!label) continue;

        targetedLower.add(lower);
        if (inp.action === 'selectPicklist') {
          const matchedOpt = field?.picklistValues?.find(
            (pv) => pv.value === inp.value || pv.label === inp.value,
          );
          const pickLabel = matchedOpt?.label || inp.value;
          violatingSteps.push(`    await recordPage.selectPicklist(${tsQuote(label)}, ${tsQuote(pickLabel)});`);
        } else if (inp.action === 'fill') {
          violatingSteps.push(`    await recordPage.fillField(${tsQuote(label)}, ${tsQuote(inp.value)});`);
        } else {
          violatingSteps.push(`    // Leave "${label}" blank to trigger ISBLANK/ISNULL condition`);
        }
      }

      const requiredFillerSteps: string[] = [];
      if (!isEditMode && targetedLower.size > 0 && desc) {
        for (const f of desc.fields) {
          const lower = f.name.toLowerCase();
          if (targetedLower.has(lower)) continue;
          if (layoutSet && !layoutSet.has(lower)) continue;
          const isRequiredOnForm =
            (!f.nillable && f.createable && !f.defaultedOnCreate) ||
            (f.name === 'Name' && f.createable && !f.autoNumber);
          if (
            isRequiredOnForm &&
            f.type !== 'boolean' &&
            !f.autoNumber &&
            f.name !== 'OwnerId'
          ) {
            const step = emitValidRequiredFieldStep(f);
            if (step) requiredFillerSteps.push(step);
          }
        }
      }

      personaLines.push(`  test(${tsQuote(fullTitle)}, async ({ sfPage }) => {`);
      let recordPageInitialized = false;
      if (isEditMode) {
        personaLines.push(`    const recordId = await getOrSeedRecord(${tsQuote(objectName)}, ${tsQuote(persona.name)});`);
        personaLines.push(`    await sfPage.openRecord(${tsQuote(objectName)}, recordId);`);
        personaLines.push(`    const recordPage = new RecordPage(sfPage.page);`);
        personaLines.push(`    await recordPage.clickEdit();`);
        recordPageInitialized = true;
      } else if (rtInfo?.recordTypeId) {
        personaLines.push(`    await sfPage.openNewRecord(${tsQuote(objectName)}, ${tsQuote(rtInfo.recordTypeId)});`);
      } else {
        personaLines.push(`    await sfPage.openNewRecord(${tsQuote(objectName)});`);
      }
      if (!recordPageInitialized) {
        personaLines.push(`    const recordPage = new RecordPage(sfPage.page);`);
      }
      if (vr.Description) {
        personaLines.push(`    // ${vr.Description.replace(/\r?\n/g, ' ')}`);
      }
      if (vr.Metadata?.errorConditionFormula) {
        personaLines.push(`    // Formula: ${vr.Metadata.errorConditionFormula.replace(/\r?\n/g, ' ').slice(0, 140)}`);
      }
      for (const step of requiredFillerSteps) personaLines.push(step);
      for (const step of violatingSteps) personaLines.push(step);
      personaLines.push(`    await recordPage.clickSave();`);
      personaLines.push(`    const errorMessage = (await recordPage.getAllErrorMessages()).join(' ') || (await recordPage.getErrorMessage());`);
      personaLines.push(`    expect(errorMessage).toContain(${tsQuote(vr.ErrorMessage || '')});`);
      personaLines.push(`    await recordPage.clickCancel();`);
      personaLines.push(`  });`);
      personaLines.push('');
    }

    if (personaLines.length > 0) {
      lines.push(`test.describe(${tsQuote(`${objectName} - Validation Rules - ${persona.name}`)}, () => {`);
      lines.push(...emitPersonaScopeGuard(persona.name));
      lines.push(...personaLines);
      lines.push(`});`);
      lines.push('');
    }
  }

  if (tests.length === 0) return null;

  return {
    fileName: `${objectName}-vr.spec.ts`,
    objectName,
    type: 'vr',
    tests,
    skippedByLicense,
    truncatedFields: [],
    notes,
    content: lines.join('\n'),
  };
}
