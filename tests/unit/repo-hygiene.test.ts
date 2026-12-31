import { describe, it } from 'node:test';
import * as assert from 'node:assert/strict';
import {
  isPlaceholderOrgId,
  isPlaceholderSalesforceHost,
  scanRepoContentForLeaks,
} from '../../cli/lint-repo-hygiene';

describe('Repository org-data & secret hygiene lint (cli/lint-repo-hygiene.ts)', () => {
  it('[POS-01] allows documented placeholder Org IDs and example Salesforce hosts', () => {
    assert.equal(isPlaceholderOrgId('00DXXXXXXXXXXXXXXX'), true);
    assert.equal(isPlaceholderOrgId('00D000000000000'), true);
    assert.equal(isPlaceholderOrgId('00D000000000000AAA'), true);

    assert.equal(isPlaceholderSalesforceHost('mycompany--qa.sandbox.my.salesforce.com'), true);
    assert.equal(isPlaceholderSalesforceHost('company--qa.sandbox.my.salesforce.com'), true);
    assert.equal(isPlaceholderSalesforceHost('mydomain--sandbox.my.site.com'), true);
    assert.equal(isPlaceholderSalesforceHost('example--uat.sandbox.my.salesforce.com'), true);
    assert.equal(isPlaceholderSalesforceHost('acme--qa.sandbox.my.salesforce.com'), true);
    assert.equal(isPlaceholderSalesforceHost('login.salesforce.com'), true);

    const issues = scanRepoContentForLeaks([
      {
        filePath: 'README.md',
        content: [
          'npm run qa:bootstrap -- --org-id 00DXXXXXXXXXXXXXXX --host mycompany--qa.sandbox.my.salesforce.com',
          'COMMUNITY_URL=https://mydomain--sandbox.my.site.com/partner',
          'Never log `Cookie: sid=...` or `{instanceUrl}/secur/frontdoor.jsp?sid={token}`',
          'const url = `${baseUrl}/secur/frontdoor.jsp?sid=${encodeURIComponent(token)}`;',
          'Developer Edition suffix: `*.develop.my.salesforce.com`',
        ].join('\n'),
      },
      {
        filePath: 'tests/unit/example.test.ts',
        content: [
          "const orgId = '00D5e000001aBcDEAQ';",
          "const url = 'https://acme--qa.sandbox.my.salesforce.com/secur/frontdoor.jsp?sid=00D5e000001aBcD!AQEAQ12345678901234567890';",
        ].join('\n'),
      },
    ]);

    assert.deepEqual(issues, []);
  });

  it('[NEG-01] catches real Org IDs, real Salesforce hosts, frontdoor URLs, and PEM private keys', () => {
    const sfDomain = ['my', 'salesforce', 'com'].join('.');
    const leakedQaHost = `globexcorp--qa.sandbox.${sfDomain}`;
    const leakedUatHost = `globexcorp--uat.sandbox.${sfDomain}`;
    const fakeRealPem = [
      '-----BEGIN PRIVATE KEY-----',
      'MIIEvQIBADANBgkqhkiG9w0BAQEFAASCBKcwggSjAgEAAoIBAQC7v8FakeKeyData0123456789',
      'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789+/==',
      '-----END PRIVATE KEY-----',
    ].join('\n');

    const issues = scanRepoContentForLeaks([
      {
        filePath: 'docs/notes.md',
        content: [
          'Org ID: 00D7R000004AbCdEAF',
          `Sandbox: https://${leakedQaHost}`,
          `Token: https://example--qa.sandbox.${sfDomain}/secur/frontdoor.jsp?sid=secret123`,
        ].join('\n'),
      },
      {
        filePath: 'tests/unit/bad.test.ts',
        content: [
          `const leakedHost = 'https://${leakedUatHost}';`,
          fakeRealPem,
        ].join('\n'),
      },
    ]);

    const kinds = issues.map((i) => `${i.file}:${i.kind}`);
    assert.ok(kinds.includes('docs/notes.md:org_id'));
    assert.ok(kinds.includes('docs/notes.md:sf_host'));
    assert.ok(kinds.includes('docs/notes.md:secret'));
    assert.ok(kinds.includes('tests/unit/bad.test.ts:sf_host'));
    assert.ok(kinds.includes('tests/unit/bad.test.ts:private_key'));
  });

  it('[BOUNDARY-01] rejects real-looking Org IDs and hosts, and honors qa-allow-placeholder escape hatch', () => {
    const sfDomain = ['my', 'salesforce', 'com'].join('.');
    const siteDomain = ['my', 'site', 'com'].join('.');
    const globexHost = `globex--qa.sandbox.${sfDomain}`;
    assert.equal(isPlaceholderOrgId('00D5e000001aBcD'), false);
    assert.equal(isPlaceholderSalesforceHost(globexHost), false);
    assert.equal(isPlaceholderSalesforceHost(`megacorp.${siteDomain}`), false);

    const suppressed = scanRepoContentForLeaks([
      {
        filePath: 'docs/custom.md',
        content: `Host: https://${globexHost} // qa-allow-placeholder`,
      },
    ]);
    assert.deepEqual(suppressed, []);
  });
});
