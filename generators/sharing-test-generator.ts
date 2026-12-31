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

function isInternalPersona(personaName: string, ctx: BaselineContext): boolean {
  const setup = ctx.personaSetup[personaName];
  const lic = setup?.userLicenseName || '';
  return !/community|customer|partner|external/i.test(lic) && !/external/i.test(personaName);
}

/**
 * 3.10 Record sharing (`sharing`) pure generator.
 * - Checks OWD (`EntityDefinition.InternalSharingModel`): if Public Read/Write or Read Only for internal
 *   users, generates one positive read test per internal persona and stops.
 * - Otherwise uses real `UserRecordAccess` for up to 5 sampled records (owned by different roles, never
 *   copying customer data into test titles) + seeded record. Stores record IDs as suite setup variables.
 * - Records role hierarchy in summary notes; never invents unverified "manager sees subordinate" tests.
 */
export function generateSharingBaseline(
  objectName: string,
  ctx: BaselineContext,
): GeneratedSuite | null {
  const sharingCtx = ctx.sharing[objectName];
  if (!sharingCtx) return null;

  const tests: GeneratedTestMeta[] = [];
  const skippedByLicense: LicenseSkipEntry[] = [];
  const notes: string[] = [];

  if (ctx.roles.length > 0) {
    notes.push(`Role hierarchy captured (${ctx.roles.length} roles) for failure diagnostics.`);
  }

  const isInternalPublic =
    sharingCtx.internalSharingModel === 'ReadWrite' ||
    sharingCtx.internalSharingModel === 'Read' ||
    sharingCtx.internalSharingModel === 'ReadWriteTransfer' ||
    sharingCtx.internalSharingModel === 'FullAccess';

  const seeder = getFirstCreateablePersona(objectName, ctx);

  const imports = [
    `import { test } from '../../fixtures/sf-fixtures';`,
    `import { assertRecordAccessible, assertButtonVisible } from '../../utils/baseline-assertions';`,
  ];
  const needsSeed = Boolean(seeder) && (isInternalPublic || sharingCtx.sampledRecords.length === 0);
  if (needsSeed) {
    imports.push(`import { getOrSeedRecord } from '../../utils/seeded-registry';`);
  }

  const lines = emitSpecHeader(
    objectName,
    `Record Sharing Baseline Coverage (OWD Internal=${sharingCtx.internalSharingModel}, External=${sharingCtx.externalSharingModel})`,
    imports,
    ctx,
  );

  if (needsSeed && seeder) {
    lines.push(...emitSeededRecordHooks({ objectName, seedingPersonaName: seeder.name }));
  }

  // Store sampled record IDs in suite setup constants — never in test titles
  if (!isInternalPublic && sharingCtx.sampledRecords.length > 0) {
    lines.push(`const SHARING_RECORD_IDS = {`);
    for (const rec of sharingCtx.sampledRecords) {
      lines.push(`  ${rec.varName}: ${tsQuote(rec.id)},`);
    }
    lines.push(`} as const;`);
    lines.push('');
  }

  if (isInternalPublic) {
    if (!seeder) {
      notes.push(`OWD for ${objectName} is ${sharingCtx.internalSharingModel} but no persona can seed a record.`);
      return null;
    }

    for (const persona of ctx.personas) {
      if (!isInternalPersona(persona.name, ctx)) continue;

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
      if (perms && !perms.PermissionsRead) continue;

      const id = buildStableTestId(objectName, 'SHARING', persona.name, 1);
      const tags = ['baseline', 'sharing', 'positive'];
      const fullTitle = formatTestTitle(
        id,
        `OWD ${sharingCtx.internalSharingModel}: internal persona can read record`,
        tags,
      );
      tests.push({ id, title: fullTitle, persona: persona.name, objectName, type: 'sharing', tags });

      lines.push(`test.describe(${tsQuote(`${objectName} - Sharing (OWD) - ${persona.name}`)}, () => {`);
      lines.push(...emitPersonaScopeGuard(persona.name));
      lines.push(`  test(${tsQuote(fullTitle)}, async ({ sfPage }) => {`);
      lines.push(`    await sfPage.openRecord(${tsQuote(objectName)}, seededRecordId);`);
      lines.push(`    await assertRecordAccessible(sfPage.page, true);`);
      lines.push(`  });`);
      lines.push(`});`);
      lines.push('');
    }
  } else {
    if (sharingCtx.sampledRecords.length === 0) {
      notes.push(
        `OWD for ${objectName} is ${sharingCtx.internalSharingModel} but no sampled records were found; skipping sharing assertions.`,
      );
      return null;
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

      const accessMap = sharingCtx.accessByPersona[persona.name];
      if (!accessMap) continue;

      const personaLines: string[] = [];
      let seq = 0;
      const nextId = () => buildStableTestId(objectName, 'SHARING', persona.name, ++seq);

      sharingCtx.sampledRecords.forEach((rec, idx) => {
        const access = accessMap[rec.id];
        if (!access) return;

        const sampleLabel = `sample #${idx + 1}`;
        const id = nextId();
        const tags = ['baseline', 'sharing', access.hasRead ? 'positive' : 'negative'];
        const fullTitle = formatTestTitle(
          id,
          `Record access (${sampleLabel}): read=${access.hasRead}${access.hasRead ? `, edit=${access.hasEdit}` : ''}`,
          tags,
        );
        tests.push({ id, title: fullTitle, persona: persona.name, objectName, type: 'sharing', tags });

        personaLines.push(`  test(${tsQuote(fullTitle)}, async ({ sfPage }) => {`);
        personaLines.push(`    await sfPage.openRecord(${tsQuote(objectName)}, SHARING_RECORD_IDS.${rec.varName});`);
        personaLines.push(`    await assertRecordAccessible(sfPage.page, ${String(access.hasRead)});`);
        if (access.hasRead) {
          personaLines.push(`    await assertButtonVisible(sfPage.page, 'Edit', ${String(access.hasEdit)}, 'record');`);
        }
        personaLines.push(`  });`);
        personaLines.push('');
      });

      if (personaLines.length > 0) {
        lines.push(`test.describe(${tsQuote(`${objectName} - Sharing - ${persona.name}`)}, () => {`);
        lines.push(...emitPersonaScopeGuard(persona.name));
        lines.push(...personaLines);
        lines.push(`});`);
        lines.push('');
      }
    }
  }

  if (tests.length === 0) return null;

  return {
    fileName: `${objectName}-sharing.spec.ts`,
    objectName,
    type: 'sharing',
    tests,
    skippedByLicense,
    truncatedFields: [],
    notes,
    content: lines.join('\n'),
  };
}
