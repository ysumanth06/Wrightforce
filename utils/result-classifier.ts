/**
 * 4-State Result Model, Infra-Only Retry Merge Rules & Totals Recount (HC-5, HC-8).
 *
 * Canonical states: PASS | FAIL | BLOCKED | NOT APPLICABLE
 * Precedence: FAIL > BLOCKED > NOT APPLICABLE (only if all rows N/A) > PASS.
 */

import type { FailureCategory } from './failure-analyzer';
import { redactSecrets } from './redact';

export type CanonicalResult = 'PASS' | 'FAIL' | 'BLOCKED' | 'NOT APPLICABLE';

export const INFRA_RETRY_CATEGORIES: ReadonlySet<FailureCategory> = new Set<FailureCategory>([
  'SESSION',
  'TIMEOUT',
  'ISOLATION_DATA_CONFLICT',
  'INFRASTRUCTURE_CACHE',
  'IDENTITY_GATE',
  'RECORD_NOT_RENDERED',
  'SOFT_MARKER_FALSE_BLOCK',
  'ADMIN_RESTORE_FAILURE',
]);

export interface MatrixRow {
  tcId: string;
  persona: string;
  recordIndex: number | null;
  genericLabel?: string;
  result: CanonicalResult;
  failureCategory?: FailureCategory;
  actual?: string;
  error?: string;
  screenshotPath?: string;
  firstPass?: {
    result: CanonicalResult;
    failureCategory?: FailureCategory;
    actual?: string;
  };
}

export interface TotalsSummary {
  PASS: number;
  FAIL: number;
  BLOCKED: number;
  'NOT APPLICABLE': number;
  total: number;
}

export function isInfraRetryable(category?: FailureCategory): boolean {
  return Boolean(category && INFRA_RETRY_CATEGORIES.has(category));
}

/**
 * Determine whether a matrix row is eligible for infra-only retry (HC-5).
 * Only BLOCKED rows with an infra-retryable category may retry; FAIL/PASS/N/A never retry.
 */
export function isRowInfraRetryEligible(row: MatrixRow): boolean {
  return row.result === 'BLOCKED' && isInfraRetryable(row.failureCategory);
}

/**
 * Build a sanitized MatrixRow: redacts error/actual strings and keeps `error` ONLY on FAIL/BLOCKED.
 */
export function buildMatrixRow(input: MatrixRow): MatrixRow {
  const isFailureOrBlock = input.result === 'FAIL' || input.result === 'BLOCKED';
  return {
    ...input,
    actual: input.actual ? redactSecrets(input.actual) : undefined,
    error: isFailureOrBlock && input.error ? redactSecrets(input.error) : undefined,
  };
}

/**
 * Merge retry rows back into initial pass rows (HC-5):
 * - Replaces ONLY infra-BLOCKED rows with retry outcome, attaching `firstPass`
 * - Never replaces PASS, FAIL, or NOT APPLICABLE rows (never hides a FAIL behind a PASS)
 * - Expands a login-level BLOCKED row (recordIndex === null) into matching retry rows once
 */
export function mergeRetryRows(
  initialRows: readonly MatrixRow[],
  retryRows: readonly MatrixRow[],
): MatrixRow[] {
  const byExactKey = new Map<string, MatrixRow>();
  const byUserTc = new Map<string, MatrixRow[]>();

  for (const rr of retryRows) {
    const exactKey = `${rr.tcId}||${rr.persona}||${rr.recordIndex}`;
    byExactKey.set(exactKey, rr);
    const groupKey = `${rr.tcId}||${rr.persona}`;
    const list = byUserTc.get(groupKey) || [];
    list.push(rr);
    byUserTc.set(groupKey, list);
  }

  const merged: MatrixRow[] = [];
  const expandedLoginGroups = new Set<string>();

  for (const row of initialRows) {
    if (!isRowInfraRetryEligible(row)) {
      merged.push(row);
      continue;
    }

    // Login-level block (recordIndex === null) expands to all retried record rows for that tc+persona
    if (row.recordIndex === null) {
      const groupKey = `${row.tcId}||${row.persona}`;
      const groupRetries = byUserTc.get(groupKey);
      if (groupRetries && groupRetries.length > 0 && !expandedLoginGroups.has(groupKey)) {
        expandedLoginGroups.add(groupKey);
        for (const rr of groupRetries) {
          merged.push(
            buildMatrixRow({
              ...rr,
              firstPass: {
                result: row.result,
                failureCategory: row.failureCategory,
                actual: row.actual,
              },
            }),
          );
        }
        continue;
      }
    }

    const exactKey = `${row.tcId}||${row.persona}||${row.recordIndex}`;
    const replacement = byExactKey.get(exactKey);
    if (replacement) {
      merged.push(
        buildMatrixRow({
          ...replacement,
          firstPass: {
            result: row.result,
            failureCategory: row.failureCategory,
            actual: row.actual,
          },
        }),
      );
    } else {
      merged.push(row);
    }
  }

  return merged;
}

/**
 * Consolidate a test case's final status from its user/record rows:
 * FAIL > BLOCKED > NOT APPLICABLE (only when all rows are N/A) > PASS.
 * Empty list -> BLOCKED.
 */
export function consolidateCaseResult(results: readonly CanonicalResult[]): CanonicalResult {
  if (results.length === 0) return 'BLOCKED';
  if (results.includes('FAIL')) return 'FAIL';
  if (results.includes('BLOCKED')) return 'BLOCKED';
  if (results.every((r) => r === 'NOT APPLICABLE')) return 'NOT APPLICABLE';
  return 'PASS';
}

/**
 * Recount totals across final merged rows once.
 */
export function recountTotals(rows: readonly Pick<MatrixRow, 'result'>[]): TotalsSummary {
  const totals: TotalsSummary = {
    PASS: 0,
    FAIL: 0,
    BLOCKED: 0,
    'NOT APPLICABLE': 0,
    total: rows.length,
  };
  for (const r of rows) {
    totals[r.result]++;
  }
  return totals;
}

/**
 * Build concise, PHI-safe screenshot caption: "TC-1 / Persona / [Generic Label /] RESULT".
 */
export function formatConciseCaption(
  tcId: string,
  persona: string,
  result: CanonicalResult,
  genericLabel?: string,
): string {
  const parts = [tcId.trim(), persona.trim()];
  if (genericLabel?.trim()) parts.push(genericLabel.trim());
  parts.push(result);
  return parts.join(' / ');
}
