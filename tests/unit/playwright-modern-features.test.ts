import { describe, it } from 'node:test';
import * as assert from 'node:assert/strict';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { installPopupHandler, POPUP_HANDLER_NAMES } from '../../utils/popup-handler';
import { runBoxedStep } from '../../utils/step-helper';
import { resolveScreenshotFromAttachments } from '../../utils/playwright-result-summary';
import { lintSpecSources } from '../../cli/validate';
import { computeSuiteStats } from '../../cli/stats';
import { formatTestTagOption, normalizeTags } from '../../generators/spec-emitter';
import { emitStoryPlaywrightSpec } from '../../generators/story-spec-generator';
import { parseStoryMarkdown } from '../../generators/story-parser';
import { isValidShardSpec, parseRunArgs } from '../../cli/run';

describe('Modern Playwright 1.58 Upgrades — PNB Suite (All 6 Features)', () => {
  // ─── Upgrade #1: page.addLocatorHandler() ─────────────────────────────
  it('[POS-01] installPopupHandler registers all 5 native addLocatorHandler callbacks and invokes click on trigger', async () => {
    const registered: Array<{ locator: any; handler: (loc: any) => Promise<void> }> = [];
    let clicked = 0;

    const makeLocator = (tag: string) => ({
      tag,
      first: () => makeLocator(`${tag}.first`),
      filter: () => makeLocator(`${tag}.filter`),
      click: async () => {
        clicked++;
      },
    });

    const mockPage: any = {
      getByRole: (_role: string, _opts?: any) => makeLocator('role'),
      locator: (sel: string) => makeLocator(sel),
      addLocatorHandler: async (locator: any, handler: (loc: any) => Promise<void>) => {
        registered.push({ locator, handler });
      },
      on: () => {},
    };

    await installPopupHandler(mockPage);
    // Calling a second time on the same page is idempotent (WeakSet guard)
    await installPopupHandler(mockPage);

    assert.equal(registered.length, POPUP_HANDLER_NAMES.length);
    for (const entry of registered) {
      await entry.handler(entry.locator);
    }
    assert.equal(clicked, POPUP_HANDLER_NAMES.length);
  });

  it('[NEG-01] installPopupHandler degrades gracefully when mock Page lacks addLocatorHandler', async () => {
    let loadListeners = 0;
    const minimalPage: any = {
      on: (event: string) => {
        if (event === 'load') loadListeners++;
      },
    };

    await assert.doesNotReject(async () => {
      await installPopupHandler(minimalPage);
    });
    assert.equal(loadListeners, 1);
  });

  // ─── Upgrade #2: Boxed test.step(..., { box: true }) ──────────────────
  it('[POS-02] runBoxedStep executes cleanly outside Playwright runner and returns resolved value', async () => {
    const result = await runBoxedStep('Sample boxed step', async () => 'ok-42');
    assert.equal(result, 'ok-42');
  });

  it('[NEG-02] runBoxedStep propagates inner assertion/app errors verbatim without swallowing', async () => {
    await assert.rejects(
      async () => {
        await runBoxedStep('Failing assertion step', async () => {
          throw new Error('Field "Rating" should be visible');
        });
      },
      /Field "Rating" should be visible/,
    );
  });

  // ─── Upgrade #3: ARIA Snapshots & Clock API lint awareness ────────────
  it('[POS-03] lintSpecSources accepts toMatchAriaSnapshot and assertAriaSnapshot as valid assertions', () => {
    const specContent = `
      import { test, expect } from '../../fixtures/sf-fixtures';
      test('ARIA check', { tag: ['@lwc', '@aria'] }, async ({ sfPage }) => {
        await sfPage.installClock({ time: new Date('2026-06-01T00:00:00Z') });
        await sfPage.assertAriaSnapshot('c-demo', '- button "Save"');
      });
      test('Direct expect ARIA check', { tag: ['@lwc'] }, async ({ sfPage }) => {
        await expect(sfPage.page.locator('c-demo')).toMatchAriaSnapshot('- heading "Demo"');
      });
    `;
    const issues = lintSpecSources([{ filePath: 'tests/custom/aria.spec.ts', content: specContent }]);
    assert.equal(issues.length, 0);
  });

  it('[NEG-03] lintSpecSources still flags clock-only test with zero assertions', () => {
    const specContent = `
      import { test } from '../../fixtures/sf-fixtures';
      test('Clock without assertion', { tag: ['@lwc'] }, async ({ sfPage }) => {
        await sfPage.installClock();
        await sfPage.page.clock.fastForward('05:00');
      });
    `;
    const issues = lintSpecSources([{ filePath: 'tests/custom/empty-clock.spec.ts', content: specContent }]);
    assert.equal(issues.length, 1);
    assert.match(issues[0].message, /has no assertions/i);
  });

  // ─── Upgrade #4: Native testInfo.attach() PNG resolution ──────────────
  it('[POS-04] resolveScreenshotFromAttachments prefers explicit sfPage screenshot over final/runner PNGs', () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sf-qa-attach-'));
    try {
      const explicitPng = path.join(tmpDir, 'explicit.png');
      const finalPng = path.join(tmpDir, 'final.png');
      const runnerPng = path.join(tmpDir, 'runner.png');
      fs.writeFileSync(explicitPng, 'png');
      fs.writeFileSync(finalPng, 'png');
      fs.writeFileSync(runnerPng, 'png');

      const chosen = resolveScreenshotFromAttachments([
        { name: 'screenshot', contentType: 'image/png', path: runnerPng },
        { name: 'screenshot:account_view', contentType: 'image/png', path: explicitPng },
        { name: 'screenshot:final', contentType: 'image/png', path: finalPng },
      ]);
      assert.equal(chosen, explicitPng);

      // When only final + runner exist, prefer screenshot:final
      const chosenFinal = resolveScreenshotFromAttachments([
        { name: 'screenshot', contentType: 'image/png', path: runnerPng },
        { name: 'screenshot:final', contentType: 'image/png', path: finalPng },
      ]);
      assert.equal(chosenFinal, finalPng);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('[BND-04] resolveScreenshotFromAttachments ignores non-PNG and non-existent attachment paths', () => {
    const chosen = resolveScreenshotFromAttachments([
      { name: 'trace', contentType: 'application/zip', path: '/tmp/nonexistent-trace.zip' },
      { name: 'screenshot:missing', contentType: 'image/png', path: '/tmp/definitely-missing-99999.png' },
    ]);
    assert.equal(chosen, undefined);
    assert.equal(resolveScreenshotFromAttachments([]), undefined);
  });

  // ─── Upgrade #5: Native { tag: [...] } Metadata & Stats ───────────────
  it('[POS-05] formatTestTagOption normalizes/dedups tags and story emitter uses native { tag: [...] }', () => {
    assert.deepEqual(normalizeTags(['story', '@story', ' @positive ', '']), ['@story', '@positive']);
    assert.equal(formatTestTagOption(['story', '@positive']), `{ tag: ['@story', '@positive'] }`);
    assert.equal(formatTestTagOption([]), '{}');

    const md = `
# STORY-77: Modern Native Tags
## Acceptance Criteria
AC-1:
**Given** an Admin user
**When** opening Account
**Then** Rating field is visible
`;
    const specCode = emitStoryPlaywrightSpec(parseStoryMarkdown(md));
    assert.ok(specCode.includes(`{ tag: ['@story', '@STORY-77', '@positive'] }`));
    assert.ok(!specCode.includes(`@STORY-77 @positive', async`));

    // Verify cli/stats.ts counts native { tag: [...] } accurately
    const stats = computeSuiteStats({
      files: [
        {
          filePath: 'tests/custom/story-77.spec.ts',
          suiteType: 'custom',
          content: specCode,
        },
      ],
      domainObjects: [],
    });
    assert.equal(stats.byTag['@story'], 1);
    assert.equal(stats.byTag['@story-77'], 1);
    assert.equal(stats.byTag['@positive'], 1);
  });

  // ─── Upgrade #6: Sharding & Blob Reporter CLI Parsing ─────────────────
  it('[POS-06] parseRunArgs parses --shard and --blob and validates shard boundaries', () => {
    const parsed = parseRunArgs(['--headless', '--shard', '2/4', '--blob', '--tests', 'tests/generated/']);
    assert.equal(parsed.shard, '2/4');
    assert.equal(parsed.blob, true);
    assert.equal(parsed.headless, true);
    assert.deepEqual(parsed.tests, ['tests/generated/']);

    assert.equal(isValidShardSpec('1/1'), true);
    assert.equal(isValidShardSpec('1/4'), true);
    assert.equal(isValidShardSpec('4/4'), true);
  });

  it('[BND-06] isValidShardSpec rejects out-of-range and malformed shard expressions', () => {
    assert.equal(isValidShardSpec('0/4'), false);
    assert.equal(isValidShardSpec('5/4'), false);
    assert.equal(isValidShardSpec('1/0'), false);
    assert.equal(isValidShardSpec('abc'), false);
    assert.equal(isValidShardSpec('1/2/3'), false);
    assert.equal(isValidShardSpec(''), false);
  });
});
