import { describe, it } from 'node:test';
import * as assert from 'node:assert/strict';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { convertCodegenRecording } from '../../utils/codegen-converter';
import { parseRecordArgs, recordAndAutoConvert } from '../../cli/record';
import { enrollAllowlistEntry, generateJwtCertAndConnectedAppXml } from '../../cli/bootstrap';
import { loadAllowlist } from '../../utils/org-guard';
import { lintSpecSources } from '../../cli/validate';

describe('Phase 5 PNB — Safe Codegen Converter, Bootstrap Wizard & CLI Parsing', () => {
  it('[POS-01] converts read-only assertions to sfPage TS, quarantines mutations, redacts secrets, and passes lintSpecSources', () => {
    const recording = `
      await page.goto('https://acme--qa.sandbox.my.salesforce.com/secur/frontdoor.jsp?sid=00D5e000001aBcD!AQEAQ5555555555555555555555555');
      await expect(page.getByLabel('Account Name')).toBeVisible();
      await expect(page.getByRole('button', { name: 'Submit' })).not.toBeVisible();
      await expect(page.getByText('License Active')).toContainText('Active');
      await page.getByRole('button', { name: 'Delete' }).click();
      await page.getByLabel('Phone').fill('555-0199');
    `;

    const res = convertCodegenRecording(recording, 'Account Verification');
    assert.equal(res.assertions.length, 3);
    assert.equal(res.assertions[0].kind, 'label_visible');
    assert.equal(res.assertions[0].expected, true);
    assert.equal(res.assertions[1].kind, 'role_text');
    assert.equal(res.assertions[1].expected, false);
    assert.equal(res.assertions[2].kind, 'text_contains');

    // Mutating lines quarantined — NEVER active executable statements
    assert.equal(res.reviewMutations.length, 2);
    assert.ok(res.specCode.includes('// REVIEW MUTATION: await page.getByRole'));
    assert.ok(!res.specCode.includes('\n    await page.getByRole(\'button\', { name: \'Delete\' }).click()'));
    assert.ok(!res.specCode.includes('AQEAQ5555555555'));

    // Converted spec passes static spec hygiene linter
    const lintIssues = lintSpecSources([{ filePath: 'tests/custom/rec.spec.ts', content: res.specCode }]);
    assert.equal(lintIssues.length, 0);
  });

  it('[POS-02] supports Python Playwright codegen syntax and handles empty recording cleanly', () => {
    const pyRecording = `
      expect(page.get_by_label("Status")).to_be_visible()
      expect(page.get_by_text("Hidden Field")).not_to_be_visible()
      page.get_by_role("button", name="Save").click()
    `;
    const res = convertCodegenRecording(pyRecording, 'Py Recording');
    assert.equal(res.assertions.length, 2);
    assert.equal(res.assertions[1].expected, false);
    assert.equal(res.reviewMutations.length, 1);

    // Boundary: empty recording emits valid smoke assertion
    const empty = convertCodegenRecording('', 'Empty');
    assert.equal(empty.assertions.length, 0);
    assert.equal(lintSpecSources([{ filePath: 'tests/custom/empty.spec.ts', content: empty.specCode }]).length, 0);
  });

  it('[POS-03] generates RSA JWT keypair + Connected App XML and enrolls sandbox allowlist outside git', () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sf-qa-boot-'));
    const certsDir = path.join(tmpDir, 'certs');
    const generated = generateJwtCertAndConnectedAppXml(certsDir);

    assert.ok(fs.existsSync(generated.keyPath));
    assert.ok(fs.existsSync(generated.certPath));
    assert.ok(fs.existsSync(generated.connectedAppXmlPath));
    const xml = fs.readFileSync(generated.connectedAppXmlPath, 'utf8');
    assert.ok(xml.includes('<ConnectedApp'));
    assert.ok(xml.includes('<certificate>'));

    const allowlistPath = path.join(tmpDir, 'allowlist.json');
    const enrolled = enrollAllowlistEntry(
      '00D5e000001aBcDEAQ',
      'https://acme--qa.sandbox.my.salesforce.com/lightning/home',
      allowlistPath,
    );
    assert.equal(enrolled.orgId15, '00D5e000001aBcD');
    assert.equal(enrolled.host, 'acme--qa.sandbox.my.salesforce.com');

    const loaded = loadAllowlist(allowlistPath);
    assert.deepEqual(loaded.approvedOrgIds, ['00D5e000001aBcD']);
    assert.deepEqual(loaded.approvedInstanceHosts, ['acme--qa.sandbox.my.salesforce.com']);

    // NEG: Refuses enrolling Production host into allowlist
    assert.throws(
      () => enrollAllowlistEntry('00D5e000001aBcDEAQ', 'https://acme.my.salesforce.com', allowlistPath),
      /Refused to enroll Production-looking host/,
    );
    assert.throws(
      () => enrollAllowlistEntry('00D5e000001aBcDEAQ', 'https://login.salesforce.com', allowlistPath),
      /Refused to enroll Production-looking host/,
    );

    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it('[BLK-01] parseRecordArgs parses both record and convert flags cleanly', () => {
    const rec = parseRecordArgs([
      '--persona',
      'Admin',
      '--login-as-user-id',
      '0055e000001uSr1EAE',
      '--login-as-name',
      'Test Rep',
      '--start-path',
      '/lightning/o/Account/list',
    ]);
    assert.equal(rec.convertMode, false);
    assert.equal(rec.loginAsUserId, '0055e000001uSr1EAE');
    assert.equal(rec.loginAsName, 'Test Rep');
    assert.equal(rec.startPath, '/lightning/o/Account/list');

    const conv = parseRecordArgs(['--convert', '--input', 'rec.ts', '--out', 'out.spec.ts']);
    assert.equal(conv.convertMode, true);
    assert.equal(conv.inputFile, 'rec.ts');
    assert.equal(conv.outFile, 'out.spec.ts');

    const piped = parseRecordArgs(['--convert', '--stdin', '--e2e-url', 'http://localhost:3333']);
    assert.equal(piped.convertMode, true);
    assert.equal(piped.stdin, true);
    assert.equal(piped.e2eUrl, 'http://localhost:3333');
  });

  it('[POS-04] converts toHaveValue, getByPlaceholder, multi-line toMatchAriaSnapshot, and native { tag }', () => {
    const modernRecording = `
      await expect(page.getByPlaceholder('Search Accounts...')).toHaveValue('Acme');
      await expect(page.locator('c-account-summary')).toMatchAriaSnapshot(\`
        - heading "Account Summary"
        - button "Save"
      \`);
    `;
    const res = convertCodegenRecording(modernRecording, 'Modern Codegen');
    assert.equal(res.assertions.length, 2);
    assert.ok(res.specCode.includes(`{ tag: ['@recorded'] }`));
    assert.ok(res.specCode.includes(`sfPage.assertAriaSnapshot(sfPage.page.locator('c-account-summary').first()`));
    assert.ok(res.specCode.includes(`sfPage.page.getByPlaceholder('Search Accounts...').first()).toHaveValue('Acme')`));
    assert.equal(lintSpecSources([{ filePath: 'tests/custom/modern-rec.spec.ts', content: res.specCode }]).length, 0);
  });

  it('[POS-05] recordAndAutoConvert auto-captures via _enableRecorder, converts to sfPage TS, and cleans temp file', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sf-qa-autocap-'));
    const outSpec = path.join(tmpDir, 'captured.spec.ts');
    let recordedOutputPath = '';

    try {
      const result = await recordAndAutoConvert({
        context: {
          _enableRecorder: async (params: Record<string, unknown>) => {
            recordedOutputPath = String(params.outputFile || '');
            fs.writeFileSync(
              recordedOutputPath,
              `
                await expect(page.getByLabel('Rating')).toBeVisible();
                await page.getByRole('button', { name: 'Save' }).click();
              `,
              'utf8',
            );
          },
        },
        page: {
          pause: async () => {
            throw new Error('pause() should not be called when auto-capture succeeds');
          },
          waitForEvent: async () => {},
          isClosed: () => false,
        },
        outFile: outSpec,
        testName: 'Auto Captured Account',
      });

      assert.equal(result.mode, 'auto-capture');
      assert.equal(result.assertionsCount, 1);
      assert.equal(result.quarantinedMutationsCount, 1);
      assert.ok(fs.existsSync(outSpec));
      assert.equal(fs.existsSync(recordedOutputPath), false, 'Temp raw codegen file must be cleaned up');

      const written = fs.readFileSync(outSpec, 'utf8');
      assert.ok(written.includes(`{ tag: ['@recorded'] }`));
      assert.ok(written.includes(`getByLabel('Rating'`));
      assert.ok(written.includes(`// REVIEW MUTATION:`));
      assert.equal(lintSpecSources([{ filePath: 'tests/custom/captured.spec.ts', content: written }]).length, 0);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('[NEG-05] recordAndAutoConvert falls back cleanly to page.pause() when _enableRecorder is missing or fails', async () => {
    let paused = 0;
    const res1 = await recordAndAutoConvert({
      context: {},
      page: {
        pause: async () => {
          paused++;
        },
      },
      outFile: '/tmp/unused-fallback.spec.ts',
    });
    assert.equal(res1.mode, 'inspector-fallback');
    assert.equal(paused, 1);

    const res2 = await recordAndAutoConvert({
      context: {
        _enableRecorder: async () => {
          throw new Error('Internal API changed');
        },
      },
      page: {
        pause: async () => {
          paused++;
        },
      },
      outFile: '/tmp/unused-fallback-2.spec.ts',
    });
    assert.equal(res2.mode, 'inspector-fallback');
    assert.equal(paused, 2);
  });
});
