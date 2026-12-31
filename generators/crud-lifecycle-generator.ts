import {
  buildStableTestId,
  getFirstCreateablePersona,
  getObjectPermissionForPersona,
  isComponentTestableForPersona,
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
 * 3.1 / 0.2 CRUD (`crud`) pure generator.
 * Uses effective permissions (`personaAccess`), seeds at most one record per object,
 * never saves edit forms or deletes records, and asserts every CRUD permission explicitly.
 */
export function generateCrudBaseline(
  objectName: string,
  ctx: BaselineContext,
): GeneratedSuite | null {
  const tests: GeneratedTestMeta[] = [];
  const skippedByLicense: LicenseSkipEntry[] = [];
  const notes: string[] = [];

  const seeder = getFirstCreateablePersona(objectName, ctx);
  const needsSeed = Boolean(seeder);

  const imports = [
    `import { test } from '../../fixtures/sf-fixtures';`,
    `import { assertRecordAccessible, assertButtonVisible } from '../../utils/baseline-assertions';`,
  ];
  if (needsSeed) {
    imports.push(`import { getOrSeedRecord } from '../../utils/seeded-registry';`);
  }

  const lines = emitSpecHeader(objectName, 'CRUD Baseline Coverage', imports, ctx);
  if (needsSeed && seeder) {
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
    if (!perms && !desc) {
      notes.push(`Skipped CRUD for ${persona.name} on ${objectName}: no effective permissions or describe found.`);
      continue;
    }

    const canRead = perms ? perms.PermissionsRead : Boolean(desc?.queryable);
    const canCreate = perms ? perms.PermissionsCreate : Boolean(desc?.createable);
    const canEdit = perms ? perms.PermissionsEdit : Boolean(desc?.updateable);
    const canDelete = perms ? perms.PermissionsDelete : Boolean(desc?.deletable);

    let seq = 0;
    const nextId = () => buildStableTestId(objectName, 'CRUD', persona.name, ++seq);

    lines.push(`test.describe(${tsQuote(`${objectName} - CRUD - ${persona.name}`)}, () => {`);
    lines.push(...emitPersonaScopeGuard(persona.name));

    // Read allowed / denied
    if (needsSeed) {
      const id = nextId();
      const tags = ['baseline', 'crud', canRead ? 'positive' : 'negative'];
      const rawTitle = canRead
        ? `Read allowed: record header renders`
        : `Read denied: insufficient privileges on seeded record`;
      const fullTitle = formatTestTitle(id, rawTitle, tags);
      tests.push({ id, title: fullTitle, persona: persona.name, objectName, type: 'crud', tags });

      lines.push(`  test(${tsQuote(fullTitle)}, async ({ sfPage }) => {`);
      lines.push(`    await sfPage.openRecord(${tsQuote(objectName)}, seededRecordId);`);
      lines.push(`    await assertRecordAccessible(sfPage.page, ${String(canRead)});`);
      lines.push(`  });`);
      lines.push('');
    } else if (!canRead) {
      const id = nextId();
      const tags = ['baseline', 'crud', 'negative'];
      const rawTitle = `Read denied: object home access denied`;
      const fullTitle = formatTestTitle(id, rawTitle, tags);
      tests.push({ id, title: fullTitle, persona: persona.name, objectName, type: 'crud', tags });

      lines.push(`  test(${tsQuote(fullTitle)}, async ({ sfPage }) => {`);
      lines.push(`    await sfPage.openObjectHome(${tsQuote(objectName)});`);
      lines.push(`    await assertRecordAccessible(sfPage.page, false);`);
      lines.push(`  });`);
      lines.push('');
    }

    // Create: New button on list view
    {
      const id = nextId();
      const tags = ['baseline', 'crud', canCreate ? 'positive' : 'negative'];
      const rawTitle = canCreate
        ? `Create allowed: New button visible on list view`
        : `Create denied: New button absent on list view`;
      const fullTitle = formatTestTitle(id, rawTitle, tags);
      tests.push({ id, title: fullTitle, persona: persona.name, objectName, type: 'crud', tags });

      lines.push(`  test(${tsQuote(fullTitle)}, async ({ sfPage }) => {`);
      lines.push(`    await sfPage.openObjectHome(${tsQuote(objectName)});`);
      lines.push(`    await assertButtonVisible(sfPage.page, 'New', ${String(canCreate)}, 'listView');`);
      lines.push(`  });`);
      lines.push('');
    }

    // Edit & Delete: only meaningful on record page when persona can open/read seeded record
    if (needsSeed && canRead) {
      {
        const id = nextId();
        const tags = ['baseline', 'crud', canEdit ? 'positive' : 'negative'];
        const rawTitle = canEdit
          ? `Edit allowed: Edit button visible on record`
          : `Edit denied: Edit button absent on record`;
        const fullTitle = formatTestTitle(id, rawTitle, tags);
        tests.push({ id, title: fullTitle, persona: persona.name, objectName, type: 'crud', tags });

        lines.push(`  test(${tsQuote(fullTitle)}, async ({ sfPage }) => {`);
        lines.push(`    await sfPage.openRecord(${tsQuote(objectName)}, seededRecordId);`);
        lines.push(`    await assertButtonVisible(sfPage.page, 'Edit', ${String(canEdit)}, 'record');`);
        lines.push(`  });`);
        lines.push('');
      }

      {
        const id = nextId();
        const tags = ['baseline', 'crud', canDelete ? 'positive' : 'negative'];
        const rawTitle = canDelete
          ? `Delete allowed: Delete item present in actions menu`
          : `Delete denied: Delete item absent from actions menu`;
        const fullTitle = formatTestTitle(id, rawTitle, tags);
        tests.push({ id, title: fullTitle, persona: persona.name, objectName, type: 'crud', tags });

        lines.push(`  test(${tsQuote(fullTitle)}, async ({ sfPage }) => {`);
        lines.push(`    await sfPage.openRecord(${tsQuote(objectName)}, seededRecordId);`);
        lines.push(`    await assertButtonVisible(sfPage.page, 'Delete', ${String(canDelete)}, 'actionsMenu');`);
        lines.push(`  });`);
        lines.push('');
      }
    }

    lines.push(`});`);
    lines.push('');
  }

  if (tests.length === 0) return null;

  return {
    fileName: `${objectName}-crud.spec.ts`,
    objectName,
    type: 'crud',
    tests,
    skippedByLicense,
    truncatedFields: [],
    notes,
    content: lines.join('\n'),
  };
}
