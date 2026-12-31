import { test } from '@playwright/test';

/**
 * Wrap reusable page-object / assertion helpers in Playwright boxed steps (`{ box: true }`, v1.46+)
 * so HTML reports, trace viewer, and stack traces point directly to the calling `.spec.ts` line.
 *
 * Safely falls back to direct execution when invoked outside a Playwright test worker
 * (for example, inside `node --test` unit tests).
 */
export async function runBoxedStep<T>(title: string, fn: () => Promise<T>): Promise<T> {
  if (typeof test?.step !== 'function') {
    return fn();
  }

  let fnInvoked = false;
  try {
    return await test.step(
      title,
      async () => {
        fnInvoked = true;
        return fn();
      },
      { box: true },
    );
  } catch (err) {
    if (!fnInvoked) {
      const msg = err instanceof Error ? err.message : String(err);
      if (/can only be called from a test|Playwright Test did not expect|test\(\)|not running/i.test(msg)) {
        return fn();
      }
    }
    throw err;
  }
}
