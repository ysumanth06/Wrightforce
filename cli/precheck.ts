import * as dotenv from 'dotenv';
import * as path from 'path';
dotenv.config({ path: path.resolve(__dirname, '..', '.env') });

import { getAdminConnection, getConnection, loadPersonas } from '../utils/auth';
import {
  isSupportedEnglishLocale,
  queryEffectivePermissions,
  queryPersonaSetup,
  type PersonaSetup,
} from '../utils/metadata-scanner';
import { buildSmartCreatePayload } from '../utils/data-factory';
import { getQaDefaultObjects } from '../utils/qa-config';
import { filterUiCapablePersonas } from '../generators/baseline-context';
import { parseGeneratorArgs } from '../generators/test-generator';
import { OrgGuardError, verifyApprovedOrg } from '../utils/org-guard';
import { redactError } from '../utils/redact';

interface PersonaFailure {
  persona: string;
  reason: string;
}

export interface SeedErrorEntry {
  fields?: string[];
  message?: string;
  errorCode?: string;
}

export interface DescribeFieldLike {
  name: string;
  label?: string;
  type?: string;
  createable?: boolean;
  picklistValues?: Array<{ active: boolean; value: string; label?: string }>;
}

function sampleOverrideValue(field: DescribeFieldLike, messageContext: string): unknown {
  const fieldText = `${field.name} ${field.label || ''}`.toLowerCase();
  if (field.type === 'picklist' || field.type === 'multipicklist') {
    const active = field.picklistValues?.find((pv) => pv.active);
    return active?.value || 'Default';
  }
  if (
    /json|schema|parameters/i.test(fieldText) ||
    (field.type === 'textarea' && /\bjson\b/i.test(messageContext))
  ) {
    return '{"type":"object","properties":{}}';
  }
  switch (field.type) {
    case 'boolean':
      return true;
    case 'int':
    case 'double':
    case 'currency':
    case 'percent':
      return 1;
    case 'date':
      return '2030-12-31';
    case 'datetime':
      return '2030-12-31T12:00:00.000Z';
    case 'email':
      return 'qa.seed@example.com';
    case 'url':
      return 'https://example.com';
    case 'phone':
      return '555-0100';
    default:
      return `QA-${field.name.replace(/__c$/i, '')}`;
  }
}

/**
 * Pure helper: derive a suggested `seedOverrides` map for an object from Salesforce create errors
 * (`FIELD_CUSTOM_VALIDATION_EXCEPTION`, `REQUIRED_FIELD_MISSING`, etc.) and sObject describe fields.
 */
export function suggestSeedOverrides(
  errorEntries: readonly SeedErrorEntry[],
  describeFields: readonly DescribeFieldLike[],
): Record<string, unknown> {
  const suggested: Record<string, unknown> = {};
  const byName = new Map(describeFields.map((f) => [f.name.toLowerCase(), f]));

  for (const entry of errorEntries) {
    const msg = entry.message || '';
    const matchedFields: DescribeFieldLike[] = [];

    for (const apiName of entry.fields || []) {
      const found = byName.get(apiName.toLowerCase());
      if (found) matchedFields.push(found);
      else suggested[apiName] = 'QA-Override-Value';
    }

    // Apex triggers often omit `fields[]` and mention field API names or labels inside `message`
    if (matchedFields.length === 0 && msg) {
      const lowerMsg = msg.toLowerCase();
      for (const f of describeFields) {
        if (f.createable === false) continue;
        const nameMatch = f.name.length >= 4 && lowerMsg.includes(f.name.toLowerCase());
        const labelMatch = Boolean(f.label && f.label.length >= 4 && lowerMsg.includes(f.label.toLowerCase()));
        if (nameMatch || labelMatch) {
          matchedFields.push(f);
        }
      }
    }

    for (const f of matchedFields) {
      if (!(f.name in suggested)) {
        suggested[f.name] = sampleOverrideValue(f, msg);
      }
    }
  }

  return suggested;
}

/**
 * 4.4 `npm run qa:precheck -- --objects Account,Contact [--suggest-overrides]`:
 * API-only preflight per UI-capable persona, under a minute:
 * - Verifies each persona's User is active (`User.IsActive === true`)
 * - Warns (non-fatal) if LWC Debug Mode is enabled (`UserPreferencesUserDebugModePref`)
 * - Authenticates as each persona
 * - Describes each object and compares readable/createable with `personaAccess`
 * - Verifies the seeding persona can build/create a seeded record
 * - With `--suggest-overrides`, prints a ready-to-paste `seedOverrides` JSON block on seed failure
 * - Exits 1 on any failure with a one-line reason per persona.
 */
async function main(): Promise<void> {
  const rawArgv = process.argv.slice(2);
  const suggestOverridesFlag = rawArgv.includes('--suggest-overrides');
  const readOnlyFlag =
    rawArgv.includes('--read-only') ||
    rawArgv.includes('--no-seed') ||
    process.env.QA_READ_ONLY === 'true';
  const cleanArgv = rawArgv.filter((a) => !['--suggest-overrides', '--read-only', '--no-seed'].includes(a));
  const options = parseGeneratorArgs(cleanArgv, getQaDefaultObjects());
  const startTime = Date.now();

  console.log('╔══════════════════════════════════════════════════╗');
  console.log('║   Proof - API Pre-Check                          ║');
  console.log('╚══════════════════════════════════════════════════╝');
  console.log(`\nObjects: ${options.objects.join(', ')}${readOnlyFlag ? ' (read-only mode)' : ''}\n`);

  const adminConn = await getAdminConnection();
  let adminOrgId15: string;
  try {
    const verified = await verifyApprovedOrg(adminConn, 'precheck');
    adminOrgId15 = verified.orgId15;
    const orgLabel = verified.organizationType || (verified.isSandbox ? 'Sandbox' : 'Dev Org');
    console.log(`✅ Org guard verified approved org (${verified.instanceHost}, ${orgLabel})\n`);
  } catch (err) {
    if (err instanceof OrgGuardError) {
      console.error(`❌ ${err.message}`);
      process.exit(err.exitCode);
    }
    throw err;
  }
  let allPersonas = loadPersonas();
  if (options.personas && options.personas.length > 0) {
    const wanted = new Set(options.personas.map((p) => p.toLowerCase()));
    allPersonas = allPersonas.filter((p) => wanted.has(p.name.toLowerCase()));
  }

  const setups: Record<string, PersonaSetup | null> = {};
  for (const p of allPersonas) {
    setups[p.name] = await queryPersonaSetup(adminConn, p.username);
  }

  const { uiCapable, skipped } = filterUiCapablePersonas(allPersonas, setups);
  const failures: PersonaFailure[] = [];

  for (const s of skipped) {
    if (s.reason.includes('not found')) {
      failures.push({ persona: s.personaName, reason: s.reason });
    }
  }

  const seededObjectVerified = new Set<string>();
  const suggestedOverridesByObject: Record<string, Record<string, unknown>> = {};

  for (const persona of uiCapable) {
    const setup = setups[persona.name]!;
    if (!setup.isActive) {
      failures.push({ persona: persona.name, reason: `User "${persona.username}" is inactive` });
      continue;
    }
    if (setup.languageLocaleKey && !isSupportedEnglishLocale(setup.languageLocaleKey)) {
      failures.push({
        persona: persona.name,
        reason: `User "${persona.username}" has LanguageLocaleKey="${setup.languageLocaleKey}" (only English en_* user language is supported)`,
      });
      continue;
    }
    if (setup.debugModeEnabled) {
      console.warn(
        `  ⚠️  ${persona.name}: Lightning Web Components Debug Mode is enabled (UserPreferencesUserDebugModePref=true) — UI runs may be 2-3x slower.`,
      );
    }

    const eff = await queryEffectivePermissions(adminConn, persona, { setup });
    let pConn;
    try {
      pConn = await getConnection(persona);
      await verifyApprovedOrg(pConn, 'precheck', { expectedOrgId15: adminOrgId15 });
    } catch (err) {
      if (err instanceof OrgGuardError) {
        console.error(`❌ ${persona.name}: ${err.message}`);
        process.exit(err.exitCode);
      }
      failures.push({
        persona: persona.name,
        reason: `Authentication failed (${redactError(err)})`,
      });
      continue;
    }

    const personaReasons: string[] = [];

    for (const objectName of options.objects) {
      const expectedObj = eff?.objectAccess.find((o) => o.SobjectType === objectName);
      try {
        const desc = (await pConn.sobject(objectName).describe()) as any;
        const readable = Boolean(desc.queryable);
        const createable = Boolean(desc.createable);

        if (expectedObj && expectedObj.PermissionsRead !== readable) {
          personaReasons.push(
            `${objectName} read mismatch (describe=${readable}, personaAccess=${expectedObj.PermissionsRead})`,
          );
        }
        if (expectedObj && expectedObj.PermissionsCreate !== createable) {
          personaReasons.push(
            `${objectName} create mismatch (describe=${createable}, personaAccess=${expectedObj.PermissionsCreate})`,
          );
        }

        // Verify seeding persona can build a valid create payload for each object (skipped in read-only mode)
        if (!readOnlyFlag && createable && !seededObjectVerified.has(objectName)) {
          try {
            const payload = await buildSmartCreatePayload(pConn, objectName);
            const created = await pConn.sobject(objectName).create(payload);
            if (!created.success || !created.id) {
              personaReasons.push(`${objectName} seed create failed`);
            } else {
              await pConn.sobject(objectName).del(created.id).catch(() => {});
              seededObjectVerified.add(objectName);
            }
          } catch (seedErr: any) {
            const entries: SeedErrorEntry[] = Array.isArray(seedErr?.data)
              ? seedErr.data
              : [{ message: seedErr instanceof Error ? seedErr.message : String(seedErr), fields: seedErr?.fields }];
            const detail = entries.map((d) => d.message || JSON.stringify(d)).join(' | ');
            personaReasons.push(`${objectName} seed create failed (${detail})`);
            if (suggestOverridesFlag) {
              const suggested = suggestSeedOverrides(entries, desc.fields || []);
              if (Object.keys(suggested).length > 0) {
                suggestedOverridesByObject[objectName] = suggested;
              }
            }
          }
        }
      } catch (descErr) {
        if (!expectedObj || expectedObj.PermissionsRead) {
          personaReasons.push(
            `${objectName} describe failed (${descErr instanceof Error ? descErr.message : String(descErr)})`,
          );
        }
      }
    }

    if (personaReasons.length > 0) {
      failures.push({ persona: persona.name, reason: personaReasons.join('; ') });
    } else {
      console.log(`  ✅ ${persona.name}: active, authenticated, describe matches personaAccess`);
    }
  }

  if (!readOnlyFlag) {
    for (const objectName of options.objects) {
      if (!seededObjectVerified.has(objectName)) {
        failures.push({
          persona: 'Seeding',
          reason: `No UI-capable persona could create a seeded ${objectName} record`,
        });
      }
    }
  }

  const elapsed = ((Date.now() - startTime) / 1000).toFixed(1);
  console.log(`\nPre-check finished in ${elapsed}s.`);

  if (failures.length > 0) {
    console.log('\nFailures (one line per persona):');
    for (const f of failures) {
      console.log(`  ❌ ${f.persona}: ${f.reason}`);
    }
    if (suggestOverridesFlag && Object.keys(suggestedOverridesByObject).length > 0) {
      console.log('\n--- Suggested config/qa.config.json seedOverrides ---');
      console.log(JSON.stringify({ seedOverrides: suggestedOverridesByObject }, null, 2));
    }
    process.exit(1);
  }

  console.log('✅ All pre-checks passed.');
}

if (require.main === module) {
  main().catch((err) => {
    console.error('Pre-check failed:', redactError(err));
    process.exit(err instanceof OrgGuardError ? err.exitCode : 1);
  });
}
