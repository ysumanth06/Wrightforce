/**
 * Safe Playwright Codegen -> `sfPage` TypeScript Assertion Converter (adapted from `sf-qa-tcr` `recorder.py`).
 *
 * - Converts read-only visibility/text assertions on `getByLabel`, `getByRole`, `getByText`
 *   (both TypeScript and Python codegen syntax) into structured assertions & native `sfPage` TS specs.
 * - Quarantines mutating actions (`click`, `fill`, `press`, `check`, `uncheck`, `selectOption`,
 *   `setInputFiles`) into a `reviewMutations[]` list & commented lines so mutations NEVER run automatically.
 * - Redacts any secret patterns encountered in recorded code.
 */

import { redactSecrets } from './redact';

export interface ConvertedAssertion {
  kind: 'label_visible' | 'role_text' | 'text_contains' | 'placeholder_value' | 'aria_snapshot';
  target: string;
  role?: string;
  expected: boolean;
  expectedText?: string;
  tsStatement: string;
}

export interface CodegenConversionResult {
  assertions: ConvertedAssertion[];
  reviewMutations: string[];
  specCode: string;
}

const MUTATION_RE =
  /\.(?:click|dblclick|fill|type|press|check|uncheck|selectOption|select_option|setInputFiles|set_input_files)\s*\(/i;

function esc(s: string): string {
  return s.replace(/\\/g, '\\\\').replace(/'/g, "\\'");
}

function escTemplate(s: string): string {
  return s.replace(/\\/g, '\\\\').replace(/`/g, '\\`').replace(/\$\{/g, '\\${');
}

function resolveSfLocator(
  locatorExpr: string,
): { kind: ConvertedAssertion['kind']; target: string; role?: string; sfLocator: string } | null {
  const labelMatch = locatorExpr.match(/get(?:By|_by_)Label\(\s*['"]([^'"]+)['"]/i);
  if (labelMatch) {
    const target = labelMatch[1];
    return {
      kind: 'label_visible',
      target,
      sfLocator: `sfPage.page.getByLabel('${esc(target)}', { exact: true }).first()`,
    };
  }

  const roleMatch = locatorExpr.match(
    /get(?:By|_by_)Role\(\s*['"]([^'"]+)['"](?:\s*,\s*(?:\{[^}]*name:\s*['"]([^'"]+)['"][^}]*\}|name=['"]([^'"]+)['"]))?/i,
  );
  if (roleMatch) {
    const role = roleMatch[1];
    const name = roleMatch[2] || roleMatch[3] || '';
    const nameOpt = name ? `, { name: '${esc(name)}' }` : '';
    return {
      kind: 'role_text',
      role,
      target: name || role,
      sfLocator: `sfPage.page.getByRole('${esc(role)}' as any${nameOpt}).first()`,
    };
  }

  const textMatch = locatorExpr.match(/get(?:By|_by_)Text\(\s*['"]([^'"]+)['"]/i);
  if (textMatch) {
    const target = textMatch[1];
    return {
      kind: 'text_contains',
      target,
      sfLocator: `sfPage.page.getByText('${esc(target)}').first()`,
    };
  }

  const placeholderMatch = locatorExpr.match(/get(?:By|_by_)Placeholder\(\s*['"]([^'"]+)['"]/i);
  if (placeholderMatch) {
    const target = placeholderMatch[1];
    return {
      kind: 'placeholder_value',
      target,
      sfLocator: `sfPage.page.getByPlaceholder('${esc(target)}').first()`,
    };
  }

  const testIdMatch = locatorExpr.match(/get(?:By|_by_)TestId\(\s*['"]([^'"]+)['"]/i);
  if (testIdMatch) {
    const target = testIdMatch[1];
    return {
      kind: 'placeholder_value',
      target,
      sfLocator: `sfPage.page.getByTestId('${esc(target)}').first()`,
    };
  }

  const rawLocMatch = locatorExpr.match(/\.locator\(\s*['"]([^'"]+)['"]\s*\)/i);
  if (rawLocMatch) {
    const target = rawLocMatch[1];
    return {
      kind: 'aria_snapshot',
      target,
      sfLocator: `sfPage.page.locator('${esc(target)}').first()`,
    };
  }

  return null;
}

/**
 * Parse recorded Playwright code (TS or Python) into structured read-only assertions + quarantined mutations.
 */
export function convertCodegenRecording(rawSource: string, testName = 'Recorded QA Verification'): CodegenConversionResult {
  const safeSource = redactSecrets(rawSource || '');
  const assertions: ConvertedAssertion[] = [];
  const reviewMutations: string[] = [];

  // 0. Capture multi-line or single-line Playwright v1.49+ ARIA Snapshot assertions first
  const ariaRe =
    /expect\(([^)]+\)?)\)\.(toMatchAriaSnapshot|to_match_aria_snapshot)\(\s*(?:`([\s\S]*?)`|'((?:\\'|[^'])*)'|"((?:\\"|[^"])*)")\s*\)/g;
  let ariaMatch: RegExpExecArray | null;
  const ariaConsumed = new Set<string>();
  while ((ariaMatch = ariaRe.exec(safeSource)) !== null) {
    const locatorExpr = ariaMatch[1].trim();
    const snapshotBody = (ariaMatch[3] ?? ariaMatch[4] ?? ariaMatch[5] ?? '').trim();
    const resolved = resolveSfLocator(locatorExpr);
    if (resolved && snapshotBody) {
      ariaConsumed.add(ariaMatch[0]);
      assertions.push({
        kind: 'aria_snapshot',
        target: resolved.target,
        role: resolved.role,
        expected: true,
        expectedText: snapshotBody,
        tsStatement: `await sfPage.assertAriaSnapshot(${resolved.sfLocator}, \`\n${escTemplate(snapshotBody)}\n    \`);`,
      });
    }
  }

  let sourceForLines = safeSource;
  for (const snippet of ariaConsumed) {
    sourceForLines = sourceForLines.replace(snippet, '');
  }

  for (const rawLine of sourceForLines.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith('//') || line.startsWith('#')) continue;

    // 1. Capture read-only expect(...) assertions (visibility, text, value)
    const expectMatch = line.match(
      /expect\((.+)\)\.(not\.)?(toBeVisible|to_be_visible|not_to_be_visible|toContainText|to_contain_text|toHaveText|to_have_text|toHaveValue|to_have_value|not_to_have_value)\(([^)]*)\)/,
    );
    if (expectMatch) {
      const locatorExpr = expectMatch[1].trim();
      const hasNot =
        Boolean(expectMatch[2]) ||
        expectMatch[3] === 'not_to_be_visible' ||
        expectMatch[3] === 'not_to_have_value';
      const matcher = expectMatch[3];
      const matcherArg = expectMatch[4].trim().replace(/^['"]|['"]$/g, '');
      const expected = !hasNot;

      const resolved = resolveSfLocator(locatorExpr);
      if (resolved) {
        const isValueMatcher = /value/i.test(matcher);
        const isTextMatcher = /text/i.test(matcher);
        const tsMatcher = isValueMatcher
          ? expected
            ? `.toHaveValue('${esc(matcherArg)}')`
            : `.not.toHaveValue('${esc(matcherArg)}')`
          : isTextMatcher
            ? expected
              ? `.toContainText('${esc(matcherArg)}')`
              : `.not.toContainText('${esc(matcherArg)}')`
            : expected
              ? `.toBeVisible()`
              : `.not.toBeVisible()`;

        assertions.push({
          kind: resolved.kind,
          role: resolved.role,
          target: resolved.target,
          expected,
          expectedText: isTextMatcher || isValueMatcher ? matcherArg : undefined,
          tsStatement: `await expect(${resolved.sfLocator})${tsMatcher};`,
        });
      }
      continue;
    }

    // 2. Quarantine mutating actions for human review (never executed automatically)
    if (MUTATION_RE.test(line)) {
      reviewMutations.push(line);
    }
  }

  const bodyLines: string[] = [
    `import { test, expect } from '../../fixtures/sf-fixtures';`,
    `import { assertPositivePageAnchor } from '../../utils/baseline-assertions';`,
    ``,
    `test.describe('${esc(testName)}', () => {`,
    `  test('[REC-01] ${esc(testName)}', { tag: ['@recorded'] }, async ({ sfPage }) => {`,
    `    // Navigate to target record or list view before assertions`,
    `    await assertPositivePageAnchor(sfPage.page, 'any');`,
  ];

  if (assertions.length > 0) {
    for (const a of assertions) {
      bodyLines.push(`    ${a.tsStatement}`);
    }
  } else {
    bodyLines.push(`    await expect(sfPage.page.locator('one-app-nav-bar').first()).toBeVisible();`);
  }

  if (reviewMutations.length > 0) {
    bodyLines.push(``);
    bodyLines.push(`    // REVIEW MUTATIONS (quarantined by qa:convert — never auto-enabled):`);
    for (const m of reviewMutations) {
      bodyLines.push(`    // REVIEW MUTATION: ${m}`);
    }
  }

  bodyLines.push(`  });`, `});`, ``);

  return {
    assertions,
    reviewMutations,
    specCode: bodyLines.join('\n'),
  };
}
