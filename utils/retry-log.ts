import * as fs from 'fs';
import * as path from 'path';
import type { FailureCategory } from './failure-analyzer';
import { redactSecrets } from './redact';

export interface RetryLogEntry {
  timestamp: string;
  event: 'infra_block' | 'admin_recovery' | 'infra_retry_batch_start' | 'infra_retry_complete' | 'critical_abort';
  tcId?: string;
  persona?: string;
  failureCategory?: FailureCategory;
  attempt?: number;
  message: string;
}

const DEFAULT_RETRY_LOG_PATH = path.resolve(__dirname, '..', 'test-results', 'retry-log.json');

export function writeRetryLog(
  entries: readonly RetryLogEntry[],
  filePath: string = DEFAULT_RETRY_LOG_PATH,
): string {
  const dir = path.dirname(filePath);
  if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });

  const sanitized = entries.map((e) => ({
    ...e,
    message: redactSecrets(e.message),
  }));

  fs.writeFileSync(filePath, JSON.stringify({ entries: sanitized }, null, 2), 'utf8');
  return filePath;
}

export function readRetryLog(filePath: string = DEFAULT_RETRY_LOG_PATH): RetryLogEntry[] {
  if (!fs.existsSync(filePath)) return [];
  try {
    const raw = JSON.parse(fs.readFileSync(filePath, 'utf8')) as { entries?: RetryLogEntry[] };
    return Array.isArray(raw.entries) ? raw.entries : [];
  } catch {
    return [];
  }
}
