import * as dotenv from 'dotenv';
import * as path from 'path';
import * as fs from 'fs';
dotenv.config({ path: path.resolve(__dirname, '..', '.env') });

import { getAdminConnection } from '../utils/auth';
import { validateApiName } from '../utils/soql';

const TESTS_DIR = path.resolve(__dirname, '..', 'tests');

export interface SpecFileInput {
  filePath: string;
  content: string;
}

export interface CollectedSpecReference {
  file: string;
  testId: string;
  kind: 'object' | 'field' | 'recordType' | 'picklistValue' | 'tab' | 'flow';
  objectName?: string;
  fieldLabel?: string;
  value: string;
}

export interface OrgValidationSnapshot {
  /** objectApiName -> describe summary (null/missing means object does not exist) */
  objects: Record<
    string,
    {
      fieldLabels: Set<string>;
      activeRecordTypeNames: Set<string>;
      activePicklistValuesByFieldLabel: Record<string, Set<string>>;
    }
  >;
  tabLabels: Set<string>;
  activeFlowApiNames: Set<string>;
}

export interface ValidationIssue {
  file: string;
  testId: string;
  kind: CollectedSpecReference['kind'] | 'hygiene';
  message: string;
}

/**
 * Pure static anti-reward-hacking & determinism linter for custom specs (HC-9).
 * Flags:
 *  - `test.skip(` or `test.fixme(` without `// qa-allow-skip:` justification
 *  - `waitForTimeout(` fixed sleeps
 *  - `test(...)` blocks with zero assertions (`expect`, `assert*`, `visualCheck`)
 */
export function lintSpecSources(files: readonly SpecFileInput[]): ValidationIssue[] {
  const issues: ValidationIssue[] = [];

  for (const { filePath, content } of files) {
    const lines = content.split(/\r?\n/);

    for (let i = 0; i < lines.length; i++) {
      const line = lines[i];
      const trimmed = line.trim();
      if (trimmed.startsWith('//') || trimmed.startsWith('*')) continue;

      if (/\btest\.(skip|fixme)\s*\(/.test(line) && !/qa-allow-skip:/i.test(line)) {
        const prev = i > 0 ? lines[i - 1] : '';
        if (!/qa-allow-skip:/i.test(prev)) {
          issues.push({
            file: filePath,
            testId: `L${i + 1}`,
            kind: 'hygiene',
            message: `Reward-hacking risk: found "${line.match(/test\.(?:skip|fixme)/)?.[0]}" without "// qa-allow-skip: <reason>".`,
          });
        }
      }

      if (/\bwaitForTimeout\s*\(/.test(line)) {
        issues.push({
          file: filePath,
          testId: `L${i + 1}`,
          kind: 'hygiene',
          message: 'Flaky hard sleep: replace waitForTimeout() with deterministic web-first waits.',
        });
      }
    }

    // Check each `test('title', async ... { ... })` body for at least one assertion
    const testStarts: Array<{ lineNum: number; title: string; index: number }> = [];
    const testDeclRe = /\btest\(\s*(?:'((?:\\'|[^'])*)'|"((?:\\"|[^"])*)")/g;
    let m: RegExpExecArray | null;
    while ((m = testDeclRe.exec(content)) !== null) {
      const title = unescapeQuoted(m[1], m[2]);
      const lineNum = content.slice(0, m.index).split(/\r?\n/).length;
      testStarts.push({ lineNum, title, index: m.index });
    }

    for (let t = 0; t < testStarts.length; t++) {
      const start = testStarts[t].index;
      const end = t + 1 < testStarts.length ? testStarts[t + 1].index : content.length;
      const body = content.slice(start, end);
      const hasAssertion =
        /\b(?:expect(?:\.soft)?\s*\(|assert[A-Z]\w*\s*\(|visualCheck\s*\(|verifyDatabase\s*\(|toMatchAriaSnapshot\s*\()/.test(
          body,
        );
      if (!hasAssertion) {
        issues.push({
          file: filePath,
          testId: testStarts[t].title || `L${testStarts[t].lineNum}`,
          kind: 'hygiene',
          message: `Test "${testStarts[t].title}" has no assertions (expect / assert* / visualCheck / verifyDatabase).`,
        });
      }
    }
  }

  return issues;
}

function unescapeQuoted(singleMatch?: string, doubleMatch?: string): string {
  return (singleMatch ?? doubleMatch ?? '').replace(/\\'/g, "'").replace(/\\"/g, '"').replace(/\\\\/g, '\\');
}

const QUOTED_STR = `(?:'((?:\\\\.|[^'\\\\])*)'|"((?:\\\\.|[^"\\\\])*)")`;

function extractStringArray(raw: string): string[] {
  const out: string[] = [];
  const re = new RegExp(QUOTED_STR, 'g');
  let m: RegExpExecArray | null;
  while ((m = re.exec(raw)) !== null) {
    const val = unescapeQuoted(m[1], m[2]);
    if (val) out.push(val);
  }
  return out;
}

/**
 * Pure extractor: walks `.spec.ts` source files and collects referenced objects, field labels,
 * record types, picklist values, tab labels, and flow API names tagged with file + test ID.
 */
export function collectSpecReferences(files: readonly SpecFileInput[]): CollectedSpecReference[] {
  const refs: CollectedSpecReference[] = [];

  for (const { filePath, content } of files) {
    const lines = content.split(/\r?\n/);
    let currentTestId = '(file-scope)';
    let currentObject: string | undefined;

    // Infer default object from file header or filename (e.g. Account-fields.spec.ts)
    const fileMatch = path.basename(filePath).match(/^([A-Za-z0-9_]+)-(?:crud|fields|actions|recordtypes|picklists|related-lists|compact-layout|helptext|default-values|edge-cases|sharing|vr)\.spec\.ts$/);
    if (fileMatch) currentObject = fileMatch[1];

    for (const line of lines) {
      const testDecl = line.match(/\btest\(\s*(?:'((?:\\'|[^'])*)'|"((?:\\"|[^"])*)")/);
      if (testDecl) {
        const title = (testDecl[1] ?? testDecl[2] ?? '').replace(/\\'/g, "'").replace(/\\"/g, '"');
        const idMatch = title.match(/^\[([A-Z0-9_-]+)\]/);
        currentTestId = idMatch ? idMatch[1] : title;
      }

      // Objects
      for (const re of [
        /openRecord\(\s*['"]([A-Za-z0-9_]+)['"]/g,
        /openNewRecord\(\s*['"]([A-Za-z0-9_]+)['"]/g,
        /openObjectHome\(\s*['"]([A-Za-z0-9_]+)['"]/g,
        /getOrSeedRecord\(\s*['"]([A-Za-z0-9_]+)['"]/g,
        /createSmartRecord\([^,]+,\s*['"]([A-Za-z0-9_]+)['"]/g,
        /createTestRecord\(\s*['"]([A-Za-z0-9_]+)['"]/g,
      ]) {
        for (const m of line.matchAll(re)) {
          currentObject = m[1];
          refs.push({ file: filePath, testId: currentTestId, kind: 'object', value: m[1] });
        }
      }

      // assertFieldsVisible(recordPage, ['Label1', 'Label2'], ...)
      const fieldsVisMatch = line.match(/assertFieldsVisible\([^,]+,\s*\[([^\]]+)\]/);
      if (fieldsVisMatch && currentObject) {
        for (const lbl of extractStringArray(fieldsVisMatch[1])) {
          refs.push({
            file: filePath,
            testId: currentTestId,
            kind: 'field',
            objectName: currentObject,
            value: lbl,
          });
        }
      }

      // Single-field helper calls (handles escaped quotes like 'Assistant\'s Name')
      for (const re of [
        new RegExp(`(?:isFieldVisible|isFieldEditable|isFieldRequired|fillField|getFieldHelpText|getFieldDefaultValue)\\(\\s*${QUOTED_STR}`, 'g'),
        new RegExp(`(?:assertHelpText|assertDefaultValue)\\([^,]+,\\s*${QUOTED_STR}`, 'g'),
        new RegExp(`\\{\\s*target:\\s*${QUOTED_STR},\\s*(?:contains|expected):`, 'g'),
        new RegExp(`assertFieldMaxLength\\([^,]+,\\s*[^,]+,\\s*${QUOTED_STR}`, 'g'),
      ]) {
        for (const m of line.matchAll(re)) {
          const val = unescapeQuoted(m[1], m[2]);
          if (currentObject && val) {
            refs.push({
              file: filePath,
              testId: currentTestId,
              kind: 'field',
              objectName: currentObject,
              value: val,
            });
          }
        }
      }

      // assertHighlightsFields(recordPage, ['Label1', ...])
      const hlMatch = line.match(/assertHighlightsFields\([^,]+,\s*\[([^\]]+)\]/);
      if (hlMatch && currentObject) {
        for (const lbl of extractStringArray(hlMatch[1])) {
          refs.push({
            file: filePath,
            testId: currentTestId,
            kind: 'field',
            objectName: currentObject,
            value: lbl,
          });
        }
      }

      // assertPicklistOptions(recordPage, 'Field Label', { contains: [...], ... })
      const plMatch = line.match(
        new RegExp(`assertPicklistOptions\\([^,]+,\\s*${QUOTED_STR},\\s*\\{[^}]*contains:\\s*\\[([^\\]]*)\\]`),
      );
      if (plMatch && currentObject) {
        const fieldLabel = unescapeQuoted(plMatch[1], plMatch[2]);
        refs.push({
          file: filePath,
          testId: currentTestId,
          kind: 'field',
          objectName: currentObject,
          value: fieldLabel,
        });
        for (const pv of extractStringArray(plMatch[3])) {
          refs.push({
            file: filePath,
            testId: currentTestId,
            kind: 'picklistValue',
            objectName: currentObject,
            fieldLabel,
            value: pv,
          });
        }
      }

      // assertDependentPicklist(recordPage, { controller: '...', target: '...', contains: [...] })
      const depMatch = line.match(
        /assertDependentPicklist\([^,]+,\s*\{[^}]*controller:\s*['"]([^'"]+)['"][^}]*target:\s*['"]([^'"]+)['"][^}]*contains:\s*\[([^\]]*)\]/,
      );
      if (depMatch && currentObject) {
        const [, controllerLbl, targetLbl, containsRaw] = depMatch;
        refs.push({ file: filePath, testId: currentTestId, kind: 'field', objectName: currentObject, value: controllerLbl });
        refs.push({ file: filePath, testId: currentTestId, kind: 'field', objectName: currentObject, value: targetLbl });
        for (const pv of extractStringArray(containsRaw)) {
          refs.push({
            file: filePath,
            testId: currentTestId,
            kind: 'picklistValue',
            objectName: currentObject,
            fieldLabel: targetLbl,
            value: pv,
          });
        }
      }

      // assertRecordTypeOptions(page, { contains: [...], ... })
      const rtMatch = line.match(/assertRecordTypeOptions\([^,]+,\s*\{[^}]*contains:\s*\[([^\]]*)\]/);
      if (rtMatch && currentObject) {
        for (const rtName of extractStringArray(rtMatch[1])) {
          refs.push({
            file: filePath,
            testId: currentTestId,
            kind: 'recordType',
            objectName: currentObject,
            value: rtName,
          });
        }
      }

      // Tabs: assertTabAvailable(nav, 'Accounts', ...) or isTabVisible('Accounts')
      for (const re of [
        /assertTabAvailable\([^,]+,\s*['"]([^'"]+)['"]/g,
        /isTabVisible\(\s*['"]([^'"]+)['"]/g,
      ]) {
        for (const m of line.matchAll(re)) {
          refs.push({ file: filePath, testId: currentTestId, kind: 'tab', value: m[1] });
        }
      }

      // Flows: launchFlow('My_Flow')
      for (const m of line.matchAll(/launchFlow\(\s*['"]([A-Za-z0-9_]+)['"]/g)) {
        refs.push({ file: filePath, testId: currentTestId, kind: 'flow', value: m[1] });
      }
    }
  }

  return refs;
}

/**
 * Pure validator: checks collected references against an OrgValidationSnapshot and returns issues.
 */
export function validateReferences(
  refs: readonly CollectedSpecReference[],
  snapshot: OrgValidationSnapshot,
): ValidationIssue[] {
  const issues: ValidationIssue[] = [];
  const dedup = new Set<string>();

  const pushIssue = (ref: CollectedSpecReference, message: string) => {
    const key = `${ref.file}|${ref.testId}|${ref.kind}|${message}`;
    if (dedup.has(key)) return;
    dedup.add(key);
    issues.push({ file: ref.file, testId: ref.testId, kind: ref.kind, message });
  };

  for (const ref of refs) {
    if (ref.kind === 'object') {
      if (!snapshot.objects[ref.value]) {
        pushIssue(ref, `Object "${ref.value}" no longer exists in the org.`);
      }
    } else if (ref.kind === 'field' && ref.objectName) {
      const obj = snapshot.objects[ref.objectName];
      if (obj && !obj.fieldLabels.has(ref.value)) {
        pushIssue(ref, `Field label "${ref.value}" not found in ${ref.objectName} describe.`);
      }
    } else if (ref.kind === 'recordType' && ref.objectName) {
      const obj = snapshot.objects[ref.objectName];
      if (obj && !obj.activeRecordTypeNames.has(ref.value)) {
        pushIssue(ref, `Record type "${ref.value}" on ${ref.objectName} is inactive or deleted.`);
      }
    } else if (ref.kind === 'picklistValue' && ref.objectName && ref.fieldLabel) {
      const obj = snapshot.objects[ref.objectName];
      const activeSet = obj?.activePicklistValuesByFieldLabel[ref.fieldLabel];
      if (activeSet && !activeSet.has(ref.value)) {
        pushIssue(
          ref,
          `Picklist value "${ref.value}" on ${ref.objectName}.${ref.fieldLabel} is no longer active.`,
        );
      }
    } else if (ref.kind === 'tab') {
      if (!snapshot.tabLabels.has(ref.value)) {
        pushIssue(ref, `Tab label "${ref.value}" not found in TabDefinition.`);
      }
    } else if (ref.kind === 'flow') {
      if (!snapshot.activeFlowApiNames.has(ref.value)) {
        pushIssue(ref, `Flow "${ref.value}" is inactive or does not exist.`);
      }
    }
  }

  return issues;
}

export function findSpecFiles(dir: string): string[] {
  const files: string[] = [];
  if (!fs.existsSync(dir)) return files;

  const entries = fs.readdirSync(dir, { withFileTypes: true });
  for (const entry of entries) {
    if (entry.name === 'unit') continue;
    const fullPath = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      files.push(...findSpecFiles(fullPath));
    } else if (entry.name.endsWith('.spec.ts')) {
      files.push(fullPath);
    }
  }

  return files.sort();
}

async function main(): Promise<void> {
  const offlineOnly = process.argv.includes('--offline');
  console.log('╔══════════════════════════════════════════════════╗');
  console.log('║   SF QA Automation - Test Validator              ║');
  console.log('╚══════════════════════════════════════════════════╝\n');

  const generatedPaths = findSpecFiles(path.join(TESTS_DIR, 'generated'));
  const customPaths = findSpecFiles(path.join(TESTS_DIR, 'custom'));
  const specPaths = [...generatedPaths, ...customPaths];
  console.log(`Scanning ${specPaths.length} test spec file(s)${offlineOnly ? ' (offline lint only)' : ''}...\n`);

  const rootDir = path.resolve(__dirname, '..');
  const inputs: SpecFileInput[] = specPaths.map((fp) => ({
    filePath: path.relative(rootDir, fp),
    content: fs.readFileSync(fp, 'utf8'),
  }));
  const customInputs: SpecFileInput[] = customPaths.map((fp) => ({
    filePath: path.relative(rootDir, fp),
    content: fs.readFileSync(fp, 'utf8'),
  }));

  const hygieneIssues = lintSpecSources(customInputs);

  if (offlineOnly) {
    if (hygieneIssues.length === 0) {
      console.log('✅ Static spec hygiene lint passed (0 issues).');
    } else {
      console.log(`❌ Found ${hygieneIssues.length} spec hygiene issue(s):\n`);
      for (const issue of hygieneIssues) {
        console.log(`  [${issue.file}] ${issue.testId}: ${issue.message}`);
      }
      process.exit(1);
    }
    return;
  }

  const refs = collectSpecReferences(inputs);
  const objectNames = [...new Set(refs.filter((r) => r.kind === 'object').map((r) => r.value))];
  const hasTabs = refs.some((r) => r.kind === 'tab');
  const hasFlows = refs.some((r) => r.kind === 'flow');

  const conn = await getAdminConnection();
  const snapshot: OrgValidationSnapshot = {
    objects: {},
    tabLabels: new Set(),
    activeFlowApiNames: new Set(),
  };

  for (const objName of objectNames) {
    try {
      const validObj = validateApiName(objName);
      const desc = (await conn.describe(validObj)) as any;
      const fieldLabels = new Set<string>();
      const activePicklistValuesByFieldLabel: Record<string, Set<string>> = {};

      for (const f of desc.fields || []) {
        if (f.label) fieldLabels.add(f.label);
        if (f.name) fieldLabels.add(f.name);
        if (f.type === 'picklist' || f.type === 'multipicklist') {
          const vals = new Set<string>();
          for (const pv of f.picklistValues || []) {
            if (pv.active) {
              if (pv.label) vals.add(pv.label);
              if (pv.value) vals.add(pv.value);
            }
          }
          if (f.label) activePicklistValuesByFieldLabel[f.label] = vals;
        }
      }

      const activeRecordTypeNames = new Set<string>();
      for (const rt of desc.recordTypeInfos || []) {
        if (rt.active !== false && !rt.master && rt.name) {
          activeRecordTypeNames.add(rt.name);
        }
      }

      snapshot.objects[objName] = {
        fieldLabels,
        activeRecordTypeNames,
        activePicklistValuesByFieldLabel,
      };
    } catch {
      // Object absent from snapshot -> reported by validateReferences
    }
  }

  if (hasTabs) {
    try {
      const tabs = await conn.query<{ Label: string }>(`SELECT Label FROM TabDefinition`);
      for (const t of tabs.records) {
        if (t.Label) snapshot.tabLabels.add(t.Label);
      }
    } catch (err) {
      console.warn(`Could not query TabDefinition: ${err}`);
    }
  }

  if (hasFlows) {
    try {
      const flows = await conn.query<{ ApiName: string }>(
        `SELECT ApiName FROM FlowDefinitionView WHERE IsActive = true`,
      );
      for (const f of flows.records) {
        if (f.ApiName) snapshot.activeFlowApiNames.add(f.ApiName);
      }
    } catch (err) {
      console.warn(`Could not query FlowDefinitionView: ${err}`);
    }
  }

  const issues = [...hygieneIssues, ...validateReferences(refs, snapshot)];

  if (issues.length === 0) {
    console.log('✅ No stale references found.');
  } else {
    console.log(`❌ Found ${issues.length} stale/invalid reference(s):\n`);
    for (const issue of issues) {
      console.log(`  [${issue.file}] ${issue.testId}: ${issue.message}`);
    }
  }

  console.log(`\n--- Summary ---`);
  console.log(`  Spec files scanned:  ${specPaths.length}`);
  console.log(`  Objects referenced:  ${objectNames.length}`);
  console.log(`  References checked:  ${refs.length}`);
  console.log(`  Issues found:        ${issues.length}`);

  if (issues.length > 0) {
    process.exit(1);
  }
}

if (require.main === module) {
  main().catch((err) => {
    console.error('Validate failed:', err);
    process.exit(1);
  });
}
