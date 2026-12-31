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
 * 3.5 Buttons and actions (`actions`) pure generator.
 * Verifies New (listView), Edit (record), Delete (actionsMenu) — both positive and negative —
 * plus quick actions listed on the persona's UI API layout (`buttonLayoutSection`).
 */
export function generateActionsBaseline(
  objectName: string,
  ctx: BaselineContext,
): GeneratedSuite | null {
  const tests: GeneratedTestMeta[] = [];
  const skippedByLicense: LicenseSkipEntry[] = [];
  const notes: string[] = [];

  const seeder = getFirstCreateablePersona(objectName, ctx);

  const imports = [
    `import { test } from '../../fixtures/sf-fixtures';`,
    `import { assertButtonVisible } from '../../utils/baseline-assertions';`,
  ];
  if (seeder) {
    imports.push(`import { getOrSeedRecord } from '../../utils/seeded-registry';`);
  }

  const lines = emitSpecHeader(objectName, 'Buttons and Quick Actions Baseline Coverage', imports, ctx);
  if (seeder) {
    lines.push(...emitSeededRecordHooks({ objectName, seedingPersonaName: seeder.name }));
  }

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
    if (!perms && !desc) continue;

    const canRead = perms ? perms.PermissionsRead : Boolean(desc?.queryable);
    const canCreate = perms ? perms.PermissionsCreate : Boolean(desc?.createable);
    const canEdit = perms ? perms.PermissionsEdit : Boolean(desc?.updateable);
    const canDelete = perms ? perms.PermissionsDelete : Boolean(desc?.deletable);

    const layout = ctx.layoutFields[layoutKey(persona.name, objectName, 'master')];
    const quickActions = (layout?.quickActions || []).filter(
      (a) => !['New', 'Edit', 'Delete'].includes(a),
    );

    let seq = 0;
    const nextId = () => buildStableTestId(objectName, 'ACTIONS', persona.name, ++seq);

    lines.push(`test.describe(${tsQuote(`${objectName} - Actions - ${persona.name}`)}, () => {`);
    lines.push(...emitPersonaScopeGuard(persona.name));

    // New button on list view
    {
      const id = nextId();
      const tags = ['baseline', 'actions', canCreate ? 'positive' : 'negative'];
      const fullTitle = formatTestTitle(
        id,
        `New button ${canCreate ? 'visible' : 'absent'} on list view`,
        tags,
      );
      tests.push({ id, title: fullTitle, persona: persona.name, objectName, type: 'actions', tags });
      lines.push(`  test(${tsQuote(fullTitle)}, async ({ sfPage }) => {`);
      lines.push(`    await sfPage.openObjectHome(${tsQuote(objectName)});`);
      lines.push(`    await assertButtonVisible(sfPage.page, 'New', ${String(canCreate)}, 'listView');`);
      lines.push(`  });`);
      lines.push('');
    }

    if (seeder && canRead) {
      // Edit button on record
      {
        const id = nextId();
        const tags = ['baseline', 'actions', canEdit ? 'positive' : 'negative'];
        const fullTitle = formatTestTitle(
          id,
          `Edit button ${canEdit ? 'visible' : 'absent'} on record page`,
          tags,
        );
        tests.push({ id, title: fullTitle, persona: persona.name, objectName, type: 'actions', tags });
        lines.push(`  test(${tsQuote(fullTitle)}, async ({ sfPage }) => {`);
        lines.push(`    await sfPage.openRecord(${tsQuote(objectName)}, seededRecordId);`);
        lines.push(`    await assertButtonVisible(sfPage.page, 'Edit', ${String(canEdit)}, 'record');`);
        lines.push(`  });`);
        lines.push('');
      }

      // Delete item in actions menu
      {
        const id = nextId();
        const tags = ['baseline', 'actions', canDelete ? 'positive' : 'negative'];
        const fullTitle = formatTestTitle(
          id,
          `Delete action ${canDelete ? 'present' : 'absent'} in actions menu`,
          tags,
        );
        tests.push({ id, title: fullTitle, persona: persona.name, objectName, type: 'actions', tags });
        lines.push(`  test(${tsQuote(fullTitle)}, async ({ sfPage }) => {`);
        lines.push(`    await sfPage.openRecord(${tsQuote(objectName)}, seededRecordId);`);
        lines.push(`    await assertButtonVisible(sfPage.page, 'Delete', ${String(canDelete)}, 'actionsMenu');`);
        lines.push(`  });`);
        lines.push('');
      }

      // Quick actions from UI API buttonLayoutSection
      for (const actionLabel of quickActions) {
        const id = nextId();
        const tags = ['baseline', 'actions', 'positive'];
        const fullTitle = formatTestTitle(id, `Quick action "${actionLabel}" available in actions menu`, tags);
        tests.push({ id, title: fullTitle, persona: persona.name, objectName, type: 'actions', tags });
        lines.push(`  test(${tsQuote(fullTitle)}, async ({ sfPage }) => {`);
        lines.push(`    await sfPage.openRecord(${tsQuote(objectName)}, seededRecordId);`);
        lines.push(`    await assertButtonVisible(sfPage.page, ${tsQuote(actionLabel)}, true, 'actionsMenu');`);
        lines.push(`  });`);
        lines.push('');
      }
    }

    lines.push(`});`);
    lines.push('');
  }

  if (tests.length === 0) return null;

  return {
    fileName: `${objectName}-actions.spec.ts`,
    objectName,
    type: 'actions',
    tests,
    skippedByLicense,
    truncatedFields: [],
    notes,
    content: lines.join('\n'),
  };
}
