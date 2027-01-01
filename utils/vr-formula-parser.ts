/**
 * Lightweight Salesforce Validation Rule `errorConditionFormula` parser.
 * Extracts deterministic violating field inputs for common VR patterns so baseline
 * VR tests populate triggering data instead of only submitting an empty form.
 */

export interface VrViolatingInput {
  fieldApiName: string;
  action: 'fill' | 'selectPicklist' | 'clear';
  value: string;
}

export interface ParsedVrFormula {
  inputs: VrViolatingInput[];
  confidence: 'high' | 'partial' | 'none';
  recordTypeName?: string;
  isEditOnly?: boolean;
}

const RESERVED_IDENTIFIERS = new Set([
  'AND',
  'OR',
  'NOT',
  'ISBLANK',
  'ISNULL',
  'ISPICKVAL',
  'TEXT',
  'LEN',
  'REGEX',
  'CONTAINS',
  'BEGINS',
  'TODAY',
  'NOW',
  'TRUE',
  'FALSE',
  'NULL',
  'PRIORVALUE',
  'ISCHANGED',
  'ISNEW',
  'IF',
  'CASE',
  'ABS',
  'LOWER',
  'UPPER',
  'TRIM',
]);

function isFieldApiName(token: string): boolean {
  if (!/^[A-Za-z][A-Za-z0-9_]*$/.test(token)) return false;
  return !RESERVED_IDENTIFIERS.has(token.toUpperCase());
}

/**
 * Parse a Salesforce VR `errorConditionFormula` into candidate violating field inputs.
 * Handles: `ISBLANK(F)`, `ISNULL(F)`, `NOT(ISBLANK(F))`, `ISPICKVAL(F, 'V')`,
 * `TEXT(F) = 'V'`, `F = 'V'`, `F < N` / `<=` / `>` / `>=`, and `NOT(REGEX(F, ...))`.
 */
export function parseVrFormula(formula: string | null | undefined): ParsedVrFormula {
  if (!formula || !formula.trim()) {
    return { inputs: [], confidence: 'none' };
  }

  const byField = new Map<string, VrViolatingInput>();
  const setIfNew = (item: VrViolatingInput) => {
    if (!isFieldApiName(item.fieldApiName)) return;
    if (!byField.has(item.fieldApiName)) {
      byField.set(item.fieldApiName, item);
    }
  };

  // 0. Extract $RecordType.Name / $RecordType.DeveloperName filter if present
  const rtMatch = formula.match(/\$RecordType\.(?:Name|DeveloperName)\s*={1,2}\s*['"]([^'"]+)['"]/i);
  const recordTypeName = rtMatch ? rtMatch[1] : undefined;

  // 1. NOT(ISBLANK(Field)) or NOT(ISNULL(Field)) -> fill a non-blank value
  for (const m of formula.matchAll(/NOT\s*\(\s*(?:ISBLANK|ISNULL)\s*\(\s*([A-Za-z][A-Za-z0-9_]*)\s*\)\s*\)/gi)) {
    const field = m[1];
    const sample = /email/i.test(field) ? 'vr-test@example.com' : 'VR-Test';
    setIfNew({ fieldApiName: field, action: 'fill', value: sample });
  }

  // 2. NOT(REGEX(Field, ...)) -> fill an intentionally invalid value
  for (const m of formula.matchAll(/NOT\s*\(\s*REGEX\s*\(\s*([A-Za-z][A-Za-z0-9_]*)\s*,/gi)) {
    const field = m[1];
    const invalid = /email/i.test(field) ? 'not-an-email' : '!!!INVALID!!!';
    setIfNew({ fieldApiName: field, action: 'fill', value: invalid });
  }

  // 3. ISPICKVAL(Field, "Value") or ISPICKVAL(Field, 'Value')
  for (const m of formula.matchAll(/ISPICKVAL\s*\(\s*([A-Za-z][A-Za-z0-9_]*)\s*,\s*['"]([^'"]+)['"]\s*\)/gi)) {
    setIfNew({ fieldApiName: m[1], action: 'selectPicklist', value: m[2] });
  }

  // 4. TEXT(Field) = "Value" or TEXT(Field) == 'Value'
  for (const m of formula.matchAll(/TEXT\s*\(\s*([A-Za-z][A-Za-z0-9_]*)\s*\)\s*={1,2}\s*['"]([^'"]+)['"]/gi)) {
    setIfNew({ fieldApiName: m[1], action: 'selectPicklist', value: m[2] });
  }

  // 5. Direct string equality: Field = 'Value' (not != and not dot/global-prefixed like $RecordType.Name)
  for (const m of formula.matchAll(/(?<![!<>=.$\w])([A-Za-z][A-Za-z0-9_]*)\s*={1,2}\s*['"]([^'"]+)['"]/g)) {
    setIfNew({ fieldApiName: m[1], action: 'fill', value: m[2] });
  }

  // 6. Numeric comparisons: Field < N, Field <= N, Field > N, Field >= N
  for (const m of formula.matchAll(/(?<![.$\w])([A-Za-z][A-Za-z0-9_]*)\s*(<=|>=|<|>)\s*(-?\d+(?:\.\d+)?)/g)) {
    const [, field, op, rawNum] = m;
    const n = Number(rawNum);
    if (!Number.isFinite(n)) continue;
    let val = n;
    if (op === '<') val = n - 1;
    else if (op === '>') val = n + 1;
    setIfNew({ fieldApiName: field, action: 'fill', value: String(val) });
  }

  // 7. Standalone ISBLANK(Field) / ISNULL(Field) / ISBLANK(TEXT(Field)) (not preceded by NOT() -> clear/leave blank
  for (const m of formula.matchAll(/(?<!NOT\s*\(\s*)(?:ISBLANK|ISNULL)\s*\(\s*(?:TEXT\s*\(\s*)?([A-Za-z][A-Za-z0-9_]*)\s*\)?\s*\)/gi)) {
    setIfNew({ fieldApiName: m[1], action: 'clear', value: '' });
  }

  const inputs = [...byField.values()];
  const hasNotIsNew = /\bNOT\s*\(\s*ISNEW\s*\(\s*\)\s*\)/i.test(formula);
  const isEditOnly =
    hasNotIsNew ||
    (/\b(?:PRIORVALUE|ISCHANGED)\b/i.test(formula) && !/\bISNEW\b/i.test(formula));
  if (inputs.length === 0) {
    return { inputs: [], confidence: 'none', recordTypeName, isEditOnly };
  }
  const hasUnsupported = /\b(?:PRIORVALUE|ISCHANGED|VLOOKUP|DISTANCE|GEOLOCATION)\b/i.test(formula);
  return {
    inputs,
    confidence: hasUnsupported ? 'partial' : 'high',
    recordTypeName,
    isEditOnly,
  };
}
