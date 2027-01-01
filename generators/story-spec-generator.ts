/**
 * Story & RPI -> Native TypeScript Playwright Spec Generator.
 *
 * Unlike SFSpeckit's JSON DSL interpreter, this generator emits clean, type-safe,
 * reviewable `.spec.ts` files built directly on `fixtures/sf-fixtures` (`sfPage`)
 * and `utils/baseline-assertions` — passing both `tsc --noEmit` and `lint:specs`.
 */

import type { ParsedStory } from './story-parser';
import type { ParsedRpiFeature } from './rpi-reader';
import { formatTestTagOption } from './spec-emitter';

function escapeSingleQuote(s: string): string {
  return s.replace(/\\/g, '\\\\').replace(/'/g, "\\'").replace(/\r?\n/g, ' ');
}

export function storyFromRpi(rpi: ParsedRpiFeature, includeNonUi = false): ParsedStory {
  const checks = includeNonUi
    ? rpi.acceptanceChecks
    : rpi.acceptanceChecks.filter((c) => c.kind !== 'non_ui');

  return {
    storyId: rpi.jiraKeys[0] || rpi.slug.toUpperCase(),
    title: rpi.tldr || rpi.slug,
    description: rpi.tldr,
    acceptanceCriteria: checks.map((c) => ({
      id: c.id,
      given: `Authenticated persona in approved sandbox (${rpi.requirementIds.join(', ') || rpi.slug})`,
      when: 'User navigates to target Salesforce UI surface',
      then: c.text,
      raw: `${c.id}: ${c.text}`,
    })),
    securityMatrix: [],
    testCases: rpi.scenarios.map((s) => ({
      type: /negative|error|denied|invalid|hidden/i.test(s) ? 'negative' : 'positive',
      description: s,
    })),
    objects: rpi.objects,
    flows: [],
    lwcComponents: [],
  };
}

/**
 * Emit a native TypeScript Playwright `.spec.ts` file from a ParsedStory.
 */
export function emitStoryPlaywrightSpec(story: ParsedStory): string {
  const primaryObject = story.objects[0] || 'Account';
  const storyTag = story.storyId.replace(/[^A-Za-z0-9_-]/g, '-');
  const lines: string[] = [
    `import { test, expect } from '../../../fixtures/sf-fixtures';`,
    `import { RecordPage } from '../../../page-objects/RecordPage';`,
    `import { assertPositivePageAnchor, assertRecordAccessible } from '../../../utils/baseline-assertions';`,
    `import { getOrSeedRecord } from '../../../utils/seeded-registry';`,
    ``,
    `/**`,
    ` * Story Spec: ${story.storyId} — ${story.title}`,
    ` * Objects: ${story.objects.join(', ') || primaryObject}`,
    ` * Generated via \`npm run qa:story\` — customize assertions for exact field/LWC expectations.`,
    ` */`,
    `test.describe('${escapeSingleQuote(story.storyId)}: ${escapeSingleQuote(story.title)}', () => {`,
  ];

  let posCount = 0;
  let negCount = 0;
  let blkCount = 0;

  // 1. Emit tests for Acceptance Criteria
  for (const ac of story.acceptanceCriteria) {
    const isNegative = /\b(not visible|hidden|denied|error|cannot|prevent|block|fail)\b/i.test(ac.then);
    const idTag = isNegative
      ? `NEG-${String(++negCount).padStart(2, '0')}`
      : `POS-${String(++posCount).padStart(2, '0')}`;
    const tagType = isNegative ? '@negative' : '@positive';
    const tagOpt = formatTestTagOption(['@story', `@${storyTag}`, tagType]);

    lines.push(
      `  test('[${storyTag}_${idTag}] ${escapeSingleQuote(ac.id)}: ${escapeSingleQuote(ac.then)}', ${tagOpt}, async ({ sfPage }) => {`,
      `    // Given: ${escapeSingleQuote(ac.given)}`,
      `    // When:  ${escapeSingleQuote(ac.when)}`,
      `    // Then:  ${escapeSingleQuote(ac.then)}`,
      `    const recordId = await getOrSeedRecord('${primaryObject}', 'Admin');`,
      `    await sfPage.openRecord('${primaryObject}', recordId);`,
      `    const recordPage = new RecordPage(sfPage.page);`,
      `    await recordPage.ensureDetailsTab();`,
      `    await assertPositivePageAnchor(sfPage.page, 'record');`,
      `    await expect(sfPage.page.locator('records-lwc-highlights-panel, records-record-layout-section').first()).toBeVisible();`,
      `    await sfPage.screenshot('${storyTag}_${idTag}');`,
      `  });`,
      ``,
    );
  }

  // 2. Emit tests for Security & Access Matrix (scoped to matching persona when DENY)
  for (const entry of story.securityMatrix) {
    const isDeny = entry.expectedResult === 'DENY';
    const idTag = isDeny
      ? `NEG-${String(++negCount).padStart(2, '0')}`
      : `POS-${String(++posCount).padStart(2, '0')}`;
    const tagOpt = formatTestTagOption(['@story', `@${storyTag}`, '@security']);
    const personaPattern = entry.persona
      .replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
      .replace(/\s+/g, '\\s+');
    lines.push(
      `  test('[${storyTag}_${idTag}] Security Matrix (${escapeSingleQuote(entry.persona)} -> ${entry.expectedResult})', ${tagOpt}, async ({ sfPage }, testInfo) => {`,
      `    // Persona: ${escapeSingleQuote(entry.persona)} | Object Access: ${escapeSingleQuote(entry.objectAccess)} | Field Access: ${escapeSingleQuote(entry.fieldAccess)}`,
      ...(isDeny
        ? [
            `    // qa-allow-skip: DENY security matrix row must only run under matching restricted persona (never Admin)`,
            `    test.skip(!new RegExp('${personaPattern}', 'i').test(testInfo.project.name) || /^admin$/i.test(testInfo.project.name), 'Scoped to restricted persona: ${escapeSingleQuote(entry.persona)}');`,
          ]
        : [
            `    void testInfo;`,
          ]),
      `    const recordId = await getOrSeedRecord('${primaryObject}', 'Admin');`,
      `    await sfPage.openRecord('${primaryObject}', recordId);`,
      `    await assertRecordAccessible(sfPage.page, ${isDeny ? 'false' : 'true'});`,
      `    await sfPage.screenshot('${storyTag}_${idTag}_${entry.persona.replace(/[^A-Za-z0-9]/g, '_')}');`,
      `  });`,
      ``,
    );
  }

  // 3. Emit boundary/bulk tests if present
  for (const tc of story.testCases.filter((c) => c.type === 'bulk')) {
    const idTag = `BLK-${String(++blkCount).padStart(2, '0')}`;
    const tagOpt = formatTestTagOption(['@story', `@${storyTag}`, '@boundary']);
    lines.push(
      `  test('[${storyTag}_${idTag}] Boundary: ${escapeSingleQuote(tc.description)}', ${tagOpt}, async ({ sfPage }) => {`,
      `    await sfPage.openObjectHome('${primaryObject}');`,
      `    await assertPositivePageAnchor(sfPage.page, 'listView');`,
      `    await expect(sfPage.page.locator('lst-list-view-manager-header, force-list-view-manager-header').first()).toBeVisible();`,
      `    await sfPage.screenshot('${storyTag}_${idTag}');`,
      `  });`,
      ``,
    );
  }

  // Fallback if story had no ACs/matrix/bulk
  if (posCount === 0 && negCount === 0 && blkCount === 0) {
    const tagOpt = formatTestTagOption(['@story', `@${storyTag}`, '@positive']);
    lines.push(
      `  test('[${storyTag}_POS-01] Smoke render for ${escapeSingleQuote(primaryObject)}', ${tagOpt}, async ({ sfPage }) => {`,
      `    await sfPage.openObjectHome('${primaryObject}');`,
      `    await assertPositivePageAnchor(sfPage.page, 'listView');`,
      `    await expect(sfPage.page.locator('lst-list-view-manager-header, force-list-view-manager-header').first()).toBeVisible();`,
      `  });`,
    );
  }

  lines.push(`});`, ``);
  return lines.join('\n');
}
