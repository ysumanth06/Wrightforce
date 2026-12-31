import { tsQuote, type BaselineContext } from './baseline-context';

export interface SeededBlockOptions {
  objectName: string;
  seedingPersonaName: string;
}

export function emitSpecHeader(
  objectName: string,
  description: string,
  imports: string[],
  ctx: BaselineContext,
): string[] {
  const dateStr = ctx.generatedDate || new Date().toISOString().split('T')[0];
  return [
    ...imports,
    '',
    '// AUTO-GENERATED BASELINE SPEC — Do not edit manually',
    `// Generated from org metadata on ${dateStr}`,
    `// Target: ${objectName} — ${description}`,
    '',
  ];
}

export function emitSeededRecordHooks(opts: SeededBlockOptions): string[] {
  return [
    `let seededRecordId = '';`,
    '',
    `test.beforeAll(async () => {`,
    `  seededRecordId = await getOrSeedRecord(${tsQuote(opts.objectName)}, ${tsQuote(opts.seedingPersonaName)});`,
    `});`,
    '',
  ];
}

export function emitPersonaScopeGuard(personaName: string, indent = '  '): string[] {
  return [
    `${indent}test.beforeEach(({ }, testInfo) => {`,
    `${indent}  test.skip(testInfo.project.name !== ${tsQuote(personaName)}, ${tsQuote(`Scoped to persona ${personaName}`)});`,
    `${indent}});`,
    '',
  ];
}

export function normalizeTags(tags: readonly string[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of tags) {
    const trimmed = raw.trim();
    if (!trimmed) continue;
    const normalized = trimmed.startsWith('@') ? trimmed : `@${trimmed}`;
    if (!seen.has(normalized)) {
      seen.add(normalized);
      out.push(normalized);
    }
  }
  return out;
}

/**
 * Format native Playwright v1.42+ test details tag object: `{ tag: ['@story', '@positive'] }`.
 */
export function formatTestTagOption(tags: readonly string[]): string {
  const normalized = normalizeTags(tags);
  if (normalized.length === 0) return '{}';
  return `{ tag: [${normalized.map((t) => tsQuote(t)).join(', ')}] }`;
}

export function formatTestTitle(id: string, title: string, tags: readonly string[]): string {
  const tagSuffix = normalizeTags(tags).join(' ');
  return `[${id}] ${title} ${tagSuffix}`.trim();
}
