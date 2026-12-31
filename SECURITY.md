# Security Policy & Threat Model

## Core Security Guarantees

1. **Fail-Closed Org Safety (`utils/org-guard.ts`)**
   - Production orgs are always refused (exit code `4`), even if misconfigured into an allowlist.
   - Approved sandbox Org IDs and My Domain hosts live outside git (`~/.sf-qa-automation/allowlist.json` or CI secret `SF_QA_ALLOWLIST_JSON`).
   - Every Salesforce connection (admin startup, direct and Login As worker sessions, API precheck personas, shared record seeding, and session re-authentication) is verified against the allowlist and asserted to match the verified admin `orgId15` (exit code `3` on cross-org mismatch).
   - Target A local LWC preview mode (`E2E_LOCAL_URL`) is restricted to loopback URLs and hard-blocks `sfPage` so local tests cannot silently connect to a live Salesforce org.

2. **Zero-Disk-Cookie Auth & Token Hygiene (`utils/auth.ts`, `playwright.config.ts`)**
   - Browser sessions are authenticated strictly in memory; `storageState` files are never written to disk.
   - Secrets, access tokens, and `frontdoor.jsp?sid=` URLs are redacted from logs, Excel reports, and Word TCR artifacts (`utils/redact.ts`, verified by `npm run qa:validate-run`).
   - **Playwright traces:** Forced `'off'` whenever `CI=true` so `Cookie: sid=...` request headers cannot leak into uploaded `blob-report` or HTML artifacts. **Local warning:** If you run locally with retries enabled (`QA_TRACE=on-first-retry` / `QA_INFRA_RETRY_ONLY=false`), trace `.zip` files in `test-results/` or `reports/html/` can contain session `sid` cookies — never commit or share local trace files.
   - **JWT revocation:** Main-process admin JWT Bearer tokens minted during setup/teardown are revoked via `POST /services/oauth2/revoke` in `globalTeardown` after record cleanup completes (skipped during parallel `--shard` runs so sibling shards sharing a Salesforce JWT session are not invalidated mid-run). Worker-process and sharded JWT tokens are not individually revoked and rely on Connected App session timeout plus `trace: 'off'` in CI. Local `sf` CLI sessions are never revoked.
   - **Supported org/user language:** Supported for Salesforce orgs and test users configured with English (`en_*`) user language (`qa:precheck` and `qa:doctor` fail fast if `User.LanguageLocaleKey` is non-English).

3. **Write & Cleanup Protections (`utils/test-data.ts`, `utils/data-factory.ts`)**
   - `--read-only` (`QA_READ_ONLY=true`) blocks `createTestRecord`, `createBulkTestRecords`, `createSmartRecord`, shared seeding, and temporary permission set assignments.
   - Prefix- and age-based cleanup (`qa:cleanup`) scopes SOQL queries by `CreatedById IN (<runner + configured personas>)` by default and refuses the generic `QA` prefix on shared sandboxes or `--all` without an explicit `--force-default-prefix` flag.

4. **CI Supply-Chain & Artifact Privacy (`.github/workflows/ci.yml`)**
   - Top-level `permissions: contents: read`; all GitHub Actions pinned to 40-character commit SHAs.
   - Salesforce secrets are scoped strictly to step-level `env:` on `qa:verify` and `qa:run` (never exposed to `npm ci`).
   - Workflow inputs are passed via environment variables and quoted (`"$TEST_PATH"`), never interpolated into shell strings.
   - Sandbox screenshots, Excel, and TCR `.docx` artifacts may contain PII/PHI. Use `screenshotMaskSelectors` (or per-call `sfPage.screenshot(name, { mask })`) to mask sensitive fields, and keep CI artifact retention short (`7` days default).

## Reporting a Vulnerability

Do not open a public issue with live org IDs, My Domain hosts, tokens, or customer records. Report security concerns privately to the repository maintainers with minimal redacted reproduction steps.
