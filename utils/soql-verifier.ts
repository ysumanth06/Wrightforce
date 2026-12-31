/**
 * Database State Verifier via authenticated jsforce Connection (zero shell execSync).
 * Proves UI actions persisted expected state into Salesforce records.
 */

import type { Connection } from 'jsforce';
import { redactError } from './redact';

export type FieldExpectation = string | number | boolean | null | RegExp | '!= null' | 'null';

export interface VerifyDatabaseResult {
  passed: boolean;
  query: string;
  expected: Record<string, FieldExpectation>;
  actual: Record<string, unknown> | null;
  errors: string[];
}

function getNestedField(record: Record<string, unknown>, fieldPath: string): unknown {
  if (fieldPath in record) return record[fieldPath];
  const parts = fieldPath.split('.');
  let cur: any = record;
  for (const p of parts) {
    if (cur == null || typeof cur !== 'object') return undefined;
    cur = cur[p];
  }
  return cur;
}

/**
 * Execute SOQL via `conn.query()` and compare first record against expected field values.
 * Supports `'!= null'`, `'null'`, `null`, `RegExp`, and strict string/primitive equality.
 */
export async function verifyDatabase(
  conn: Pick<Connection, 'query'>,
  query: string,
  expected: Record<string, FieldExpectation>,
): Promise<VerifyDatabaseResult> {
  const errors: string[] = [];
  let actual: Record<string, unknown> | null = null;

  try {
    const res = await conn.query<Record<string, unknown>>(query);
    const records = res.records || [];
    if (records.length === 0) {
      errors.push('DATABASE_MISMATCH: No records returned from SOQL query.');
      return { passed: false, query, expected, actual: null, errors };
    }

    actual = records[0];
    for (const [field, expVal] of Object.entries(expected)) {
      const actVal = getNestedField(actual, field);

      if (expVal === '!= null') {
        if (actVal === null || actVal === undefined || actVal === '') {
          errors.push(`DATABASE_MISMATCH: Field "${field}" expected non-null, got ${String(actVal)}`);
        }
      } else if (expVal === 'null' || expVal === null) {
        if (actVal !== null && actVal !== undefined) {
          errors.push(`DATABASE_MISMATCH: Field "${field}" expected null, got "${String(actVal)}"`);
        }
      } else if (expVal instanceof RegExp) {
        if (!expVal.test(String(actVal ?? ''))) {
          errors.push(`DATABASE_MISMATCH: Field "${field}" value "${String(actVal)}" did not match ${expVal}`);
        }
      } else if (String(actVal) !== String(expVal)) {
        errors.push(`DATABASE_MISMATCH: Field "${field}" expected "${String(expVal)}", got "${String(actVal)}"`);
      }
    }
  } catch (err) {
    errors.push(`SOQL execution failed: ${redactError(err)}`);
  }

  return {
    passed: errors.length === 0,
    query,
    expected,
    actual,
    errors,
  };
}
