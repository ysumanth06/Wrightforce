<div align="center">

<p>
  <img src="docs/assets/social-preview.png" alt="Proof (proof-sf) — Metadata-driven Salesforce QA automation on Playwright" width="100%" />
</p>

<p>
  <a href="https://github.com/ysumanth06/proof-sf/actions/workflows/ci.yml"><img src="https://img.shields.io/github/actions/workflow/status/ysumanth06/proof-sf/ci.yml?branch=main&style=flat-square&logo=github&label=CI" alt="CI Status" /></a>
  <a href="https://github.com/ysumanth06/proof-sf/releases/tag/v1.0.0"><img src="https://img.shields.io/badge/version-v1.0.0-0B3B8C?style=flat-square" alt="Version v1.0.0" /></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-Apache--2.0-0176D3?style=flat-square" alt="Apache-2.0 License" /></a>
  <a href="CONTRIBUTING.md"><img src="https://img.shields.io/badge/PRs-welcome-2EAD33?style=flat-square" alt="PRs Welcome" /></a>
  <a href="SECURITY.md"><img src="https://img.shields.io/badge/org--guard-fail--closed-032D60?style=flat-square" alt="Fail-Closed Org Guard" /></a>
  <br />
  <a href="https://www.salesforce.com/"><img src="https://img.shields.io/badge/Salesforce-Lightning%20%7C%20LWC-00A1E0?style=flat-square&logo=salesforce&logoColor=white" alt="Salesforce Lightning | LWC" /></a>
  <a href="https://playwright.dev/"><img src="https://img.shields.io/badge/Playwright-1.58%2B-2EAD33?style=flat-square&logo=playwright&logoColor=white" alt="Playwright 1.58+" /></a>
  <a href="https://www.typescriptlang.org/"><img src="https://img.shields.io/badge/TypeScript-5.7%2B-3178C6?style=flat-square&logo=typescript&logoColor=white" alt="TypeScript 5.7+" /></a>
  <a href="https://nodejs.org/"><img src="https://img.shields.io/badge/Node.js-22%20LTS%20%7C%2018%2B-339933?style=flat-square&logo=node.js&logoColor=white" alt="Node.js 22 LTS / 18+" /></a>
</p>

<p>
  <strong>Salesforce Dev Suite:</strong>
  <a href="https://github.com/ysumanth06/relay-sf">Relay</a> <em>(Delivery)</em> &middot;
  <a href="https://github.com/ysumanth06/weave-sf">Weave</a> <em>(Dependency Graph)</em> &middot;
  <strong><a href="https://github.com/ysumanth06/proof-sf">Proof</a></strong> <em>(QA Verification)</em>
</p>

<p>
  <a href="#-why-this-framework">Why This Framework</a> •
  <a href="#-5-minute-quick-start">5-Minute Quick Start</a> •
  <a href="#-features--examples">Features & Examples</a> •
  <a href="#-cicd--scratch-orgs">CI/CD</a> •
  <a href="#-reference-guides">Reference Guides</a> •
  <a href="#-security--privacy">Security</a> •
  <a href="#-contributing">Contributing</a>
</p>

</div>

---

## 🎯 Why This Framework?

Testing Salesforce with plain Playwright is painful: Lightning Web Components hydrate asynchronously, Dynamic Forms shift fields at runtime, one wrong `.env` can hit Production, and QA sign-off still requires manual screenshots across 6 profiles.

**Proof** solves the hard Salesforce-specific parts out of the box—whether you are brand new to Playwright or running enterprise CI pipelines.

| Pain Point in Plain Playwright | How Proof Solves It |
|---|---|
| **Accidental Production runs** | **Fail-closed `org-guard`** blocks Production (exit `4`) and any unallowlisted sandbox (exit `2`) before opening a browser. Allowlists live strictly *outside git*. |
| **Leaked `storageState` session cookies** | **100% in-memory auth** via `sf` CLI (no Connected App needed), JWT Bearer, or serial **Admin Login As** with exact-name banner verification. |
| **Writing repetitive CRUD/FLS tests by hand** | **`qa:generate` auto-builds 14 test suites** directly from org metadata, effective permissions (`Profile + PS + PSG`), Validation Rules, and Tooling API **FlexiPage Dynamic Forms**. |
| **Brittle sleeps & hidden test skips** | Built on **Playwright 1.58** (`addLocatorHandler`, boxed steps, ARIA Snapshots, Clock API) + static anti-reward-hacking lint (`lint:specs`) that bans `waitForTimeout` and empty tests. |
| **Flaky Lightning spinners vs. real bugs** | **Infra-only auto-retry** re-runs *only* transient infra errors (`timeout`, `503`, `LWC_HYDRATION`)—never hiding genuine functional failures. |
| **Manual Jira sign-off spreadsheets** | Automatically produces **Excel (`.xlsx`)**, **landscape Word TCR (`.docx`)** with embedded screenshots, **JUnit XML**, and runs a post-run secret & completeness gate (`qa:validate-run`). |

### How It Works

```mermaid
flowchart LR
    A["1. Verify Org<br/>(org-guard allowlist)"] --> B["2. Scan & Discover<br/>(Metadata, FlexiPages, %Test% Users)"]
    B --> C["3. Author Tests<br/>(qa:generate / qa:record / qa:story)"]
    C --> D["4. Run Playwright<br/>(In-Memory Auth + Infra-Only Retry)"]
    D --> E["5. Sign-Off & Clean Up<br/>(Excel, Word TCR, Hygiene Gate, qa:cleanup)"]
```

---

## ⚡ 5-Minute Quick Start

New to Playwright or Salesforce QA? Follow these steps against any **non-Production Sandbox** (English `en_*` user language).

### Prerequisites

- **Node.js v22 LTS** *(recommended for report merging; v18+ supported)*
- **Google Chrome** or **Microsoft Edge** *(set `PLAYWRIGHT_BROWSER_CHANNEL=msedge` for Edge)*
- **Salesforce CLI (`sf`)** authenticated to your QA sandbox:
  ```bash
  sf org login web -a my-qa-sandbox
  ```
  > **No Connected App required for local runs!** `sf` CLI auth works immediately. JWT Bearer auth is only needed for unattended CI/CD.

### Step 1 — Install & Enroll Your Sandbox (One-Time)

```bash
git clone https://github.com/ysumanth06/proof-sf.git
cd proof-sf
npm install

# Enroll your sandbox in ~/.sf-qa-automation/allowlist.json (stored outside git)
npm run qa:bootstrap -- --org-id 00DXXXXXXXXXXXXXXX --host mycompany--qa.sandbox.my.salesforce.com
```

### Step 2 — Run Safety & Health Checks

```bash
npm run qa:verify -- --json   # Confirms org is non-Production and allowlisted
npm run qa:doctor             # Verifies Node, Chrome/Edge, .env, personas & session
```

### Step 3 — Generate & Run Your First Tests

```bash
# Preview what will be generated without writing files
npm run qa:generate -- --objects Account,Contact --dry-run

# Generate baseline Playwright specs into tests/generated/
npm run qa:generate -- --objects Account,Contact

# Run the generated Account CRUD tests + build Excel & Word TCR sign-off reports
npm run qa:run -- --tests tests/generated/Account-crud.spec.ts --objects Account --report-all --tcr --jira JIRA-1234

# Clean up QA_PREFIX test records created during the run
npm run qa:cleanup
```

<details>
<summary><strong>Example <code>qa:generate --dry-run</code> output</strong></summary>

```text
✅ Org guard verified approved sandbox (mycompany--qa.sandbox.my.salesforce.com)

--- Dry-Run Test Counts ---

| Object  | Type       | Admin | Standard Rep | Read Only | Total |
| ---     | ---        | ---   | ---          | ---       | ---   |
| Account | crud       | 4     | 3            | 2         | 9     |
| Account | fls        | 40    | 36           | 24        | 100   |
| Account | picklist   | 5     | 5            | 0         | 10    |
| Account | vr         | 3     | 3            | 0         | 6     |
| **Total** |          | 52    | 47           | 26        | **125** |

(Dry run: no files written.)
```

</details>

> **Prefer a guided menu?** Run **`npm start`** to launch the interactive CLI menu—no need to memorize flags.

---

## ✨ Features & Examples

### 1. Auto-Generate 14 Metadata-Driven Baseline Suites (`qa:generate`)

Point `qa:generate` at **any standard, custom, or managed-package Salesforce object**. It inspects effective user permissions (`Profile + Permission Sets + Permission Set Groups`), UI API layouts, active `ValidationRule` formulas, managed-package user licenses, and Tooling API **FlexiPage Dynamic Forms**—while the **rendered Lightning UI** always decides PASS/FAIL.

| Suite Type (`--types`) | What It Tests Automatically |
|---|---|
| `crud` | Create, Read, Edit, Delete visibility & lifecycle per persona |
| `fls` | Positive & negative Field-Level Security (visible, editable, required, hidden) |
| `actions` | Quick Actions & standard/custom page buttons |
| `recordtype` | Available Record Type picker options per persona |
| `picklist` | Active picklist values & dependent picklist matrices (MSB-first `validFor` bitmap decoding) |
| `tabs` | Navigation bar & App Launcher tab availability |
| `relatedlists` | Related list presence & visibility on record pages |
| `compact` | Highlights panel / compact layout fields |
| `helptext` | Field-level inline help text tooltips |
| `defaults` | Literal default field values on New forms |
| `edge` | Max-length truncation, invalid email validation, boundary inputs |
| `sharing` | Record access / OWD & sharing visibility checks |
| `vr` | Active Validation Rule formula parsing & negative error verification |
| `flows` | Starter Screen Flow test skeletons (`--types flows`) |

```bash
# Generate only CRUD, FLS, and Validation Rule tests for a custom object
npm run qa:generate -- --objects Invoice__c --types crud,fls,vr --refresh

# Detect sandbox metadata drift and regenerate ONLY objects that changed
npm run qa:diff -- --objects Account,Contact,Invoice__c --regenerate
```

---

### 2. Record Browser Flows into Clean TypeScript (`qa:record` & `qa:convert`)

No need to write locators from scratch. `qa:record` launches an in-memory authenticated Chrome window, records your clicks and assertions, converts them into clean `sfPage` TypeScript when you close the browser, and quarantines destructive/mutating actions with `// REVIEW MUTATION:` comments.

```bash
# Record as Admin and auto-save a clean sfPage spec when you close Chrome
npm run qa:record -- --out tests/custom/account-smoke.spec.ts

# Record while impersonating a QA Test User via Login As
npm run qa:record -- \
  --login-as-user-id 005XXXXXXXXXXXXXXX \
  --login-as-name "QA Sales Rep" \
  --out tests/custom/sales-rep-check.spec.ts

# Record against a local LWC preview server (zero Salesforce auth)
npm run qa:record -- --e2e-url http://localhost:3333 --out tests/custom/local-lwc.spec.ts

# Or convert any existing Playwright codegen file (TS or Python) via stdin/file
pbpaste | npm run qa:convert -- --stdin --out tests/custom/converted.spec.ts
```

---

### 3. Generate Specs from Jira Stories or RPI Specs (`qa:story` & `qa:flow`)

Turn plain-English Given/When/Then Markdown stories or `.flow/features/` specs directly into runnable Playwright TypeScript tests with native `{ tag: [...] }` metadata.

```bash
# Generate a spec from a Markdown user story (preview first with --dry-run)
npm run qa:story -- --file stories/JIRA-1234.md --sprint sprint-25 --dry-run
npm run qa:story -- --file stories/JIRA-1234.md --sprint sprint-25

# Generate from an RPI feature folder (.flow/features/<slug>)
npm run qa:story -- --rpi-feature account-onboarding --sprint sprint-25

# Generate a Screen Flow test skeleton
npm run qa:flow -- --flow New_Customer_Onboarding
```

---

### 4. Multi-Persona Testing & Serial Admin Login As (`qa:users` + `--auth-mode login-as`)

Testing 5 profiles shouldn't require 5 passwords or 5 Connected App secrets. Discover active `%Test%` users deduplicated by effective access path (`Profile | PS | PSG`)—with built-in soft caps (`>10` / `>20` users)—then run a **serial Login As** matrix using a single Admin session with an exact-name banner identity gate before every test.

```bash
# 1. Discover unique test personas with access to an approved record and write personas.json
npm run qa:users -- --record Account=001XXXXXXXXXXXXXXX --mode sample --write-personas

# 2. Run read-only multi-persona Login As matrix (strictly workers=1, zero cookies on disk)
QA_APPROVED_RECORD_ID=001XXXXXXXXXXXXXXX npm run qa:run -- \
  --tests tests/custom/sample-login-as-matrix.spec.ts \
  --auth-mode login-as \
  --read-only \
  --report-all --tcr --jira JIRA-1234
```

---

### 5. Write Clean Custom Specs (`sfPage` Fixture + Page Objects + Playwright 1.58)

Write feature tests as native TypeScript inside `tests/custom/` (never edit `tests/generated/`). Every test gets the `sfPage` fixture (or `lwcPage` for local LWC previews) plus Salesforce-hardened Page Objects that handle Lightning spinners, popups (`page.addLocatorHandler`), and Shadow DOM automatically.

```ts
import { test, expect } from '../../fixtures/sf-fixtures';
import { RecordPage } from '../../page-objects/RecordPage';

test.describe('Account Onboarding', () => {
  test(
    '[TC-101] updates Industry and persists to Salesforce',
    { tag: ['@smoke', '@account'] },
    async ({ sfPage }) => {
      // 1. Seed a required-field-aware test record (auto-tagged with QA_PREFIX & cleanup manifest)
      const { id } = await sfPage.createSmartRecord('Account', { Name: 'Onboarding Check' });

      // 2. Navigate & interact using Salesforce Page Objects (zero waitForTimeout)
      await sfPage.openRecord('Account', id);
      const recordPage = new RecordPage(sfPage.page);
      await recordPage.clickEdit();
      await recordPage.selectPicklist('Industry', 'Technology');
      await recordPage.clickSave();

      // 3. Verify persisted database state via SOQL
      const db = await sfPage.verifyDatabase(
        `SELECT Id, Industry FROM Account WHERE Id = '${id}' LIMIT 1`,
        { Industry: 'Technology' },
      );
      expect(db.passed, db.errors.join('; ')).toBe(true);

      // 4. Capture masked evidence screenshot (auto-attached to HTML, Excel & Word TCR)
      await sfPage.screenshot('account_industry_updated');
    },
  );
});
```

#### Built-In `sfPage` Helpers & Page Objects

| Category | Available APIs & Classes |
|---|---|
| **`sfPage` Fixture** ([sf-fixtures.ts](fixtures/sf-fixtures.ts)) | `openRecord()`, `openNewRecord()`, `openObjectHome()`, `launchFlow()`, `createTestRecord()`, `createSmartRecord()`, `verifyDatabase()`, `mockRequest()`, `apiRequest()`, `withTemporaryPermissionSet()`, `screenshot(name, { mask })`, `visualCheck()`, `assertAriaSnapshot()`, `installClock()` |
| **Page Objects** ([page-objects/](page-objects/)) | `RecordPage` (details, edit, picklists, lookups, related lists, highlights, help text, defaults), `ListViewPage`, `AppNavigation`, `ScreenFlow`, `ConsoleLayout` (Service/Sales Console tabs & utility bar), `ReportPage`, `VisualforcePage`, `CommunityPage` |
| **Utilities & Explorers** | `IframeEngine` (nested iframes + Shadow DOM), `csv-loader`, `data-tree-seeder` (`sf data import tree`), `npm run explore` / `explore:metadata` / `explore:flow` / `explore:tabs` |
| **Starter Templates** ([tests/custom/](tests/custom/)) | `sample-lwc-component.spec.ts` (ARIA Snapshot + Clock API + keyboard a11y), `sample-login-as-matrix.spec.ts`, `sample-screen-flow.spec.ts`, `sample-multi-step-workflow.spec.ts`, `community-smoke.spec.ts` |

---

### 6. Audit-Ready Reporting, Hygiene Gate & Cleanup

```bash
# Run tests + infra-only auto-retry + Excel + landscape Word TCR + JUnit XML
npm run qa:run -- --tests tests/custom/ --report-all --tcr --junit --jira JIRA-1234

# Build or rebuild Word TCR from an existing Playwright JSON result file
npm run qa:tcr -- --story JIRA-1234 --results test-results/playwright-results.json --json

# Run post-run sign-off hygiene gate (secret scan, screenshot manifest, FAIL comments, blank hash)
npm run qa:validate-run -- --tcr "reports/JIRA-1234 QA TCR.docx" --summary reports/tcr-summary.json --json

# Inspect suite coverage, tag counts, and uncovered Screen Flows
npm run qa:stats

# Clean up QA_PREFIX records (scoped to runner & persona CreatedById by default)
npm run qa:cleanup
```

---

## 🔄 CI/CD & Scratch Orgs

### Zero-Org Fast Verification (Runs on Every PR)

```bash
npm run typecheck && npm run test:unit && npm run lint:specs && npm run lint:repo
```

- **`.github/workflows/ci.yml`** runs `typecheck`, `test:unit` (111+ zero-org unit tests), `lint:specs` (anti-reward-hacking static lint), and `lint:repo` (Org ID, Salesforce host, and secret leak guard) on every push and PR.
- Supports manual **`workflow_dispatch` sharded sandbox E2E** (`shards: 1 | 2 | 4`) with automatic Playwright `blob-report` merging (`npm run qa:merge-reports`) and JUnit XML output for Xray, Zephyr, Azure DevOps, or Jenkins.
- **`.github/workflows/scratch-smoke.yml`** supports zero-footprint live smoke testing against an ephemeral **1-day English (`en_US`) Scratch Org** using a single `SF_DEVHUB_AUTH_URL` secret, then deletes the scratch org in `if: always()`.

---

## 📚 Reference Guides

<details>
<summary><strong>Complete CLI Command Reference (20+ commands)</strong></summary>

#### Setup, Safety & Discovery
| Command | Purpose |
|---|---|
| `npm start` | Interactive guided launcher menu for beginners |
| `npm run qa:bootstrap -- [--org-id ID --host HOST] [--jwt-wizard]` | Initialize local config, enroll sandbox in `~/.sf-qa-automation/allowlist.json`, optionally generate RSA cert + Connected App XML |
| `npm run qa:verify -- [--target-org ALIAS] [--json]` | Fail-closed org check: blocks Production (exit `4`) and unallowlisted orgs (exit `2`) |
| `npm run qa:doctor` | Read-only environment, Chrome/Edge, allowlist, auth, and persona health check |
| `npm run qa:users -- [--record label=Id] [--mode sample\|exhaustive] [--confirm-count N] [--justification "..."] [--write-personas] [--json]` | Discover active `%Test%` users, query `UserRecordAccess`, deduplicate by access path, enforce >10 / >20 soft caps |
| `npm run qa:precheck -- --objects Account,Contact [--read-only] [--suggest-overrides]` | API preflight per UI-capable persona (describe vs. effective permissions, LWC Debug Mode warning, optional `seedOverrides` suggestion) |

#### Test Generation, Exploration & Recording
| Command | Purpose |
|---|---|
| `npm run qa:generate -- --objects Account,Contact [--types ...] [--personas ...] [--refresh] [--dry-run]` | Generate up to 14 metadata-driven baseline suites in `tests/generated/` |
| `npm run qa:story -- --file <story.md> \| --rpi-feature <slug> [--sprint sprint-25] [--dry-run]` | Generate native TypeScript `sfPage` specs with `{ tag: [...] }` from GWT Markdown stories or `.flow/features/` |
| `npm run qa:flow -- --flow Flow_API_Name` | Generate a Screen Flow test skeleton |
| `npm run qa:record -- [--out tests/custom/rec.spec.ts] [--persona Admin] [--login-as-user-id ID --login-as-name "Name"] [--e2e-url http://localhost:3333]` | Record in-memory authenticated Chrome actions and auto-convert to `sfPage` TypeScript on browser close |
| `npm run qa:convert -- (--input recorded.ts \| --stdin) [--out tests/custom/rec.spec.ts]` | Convert Playwright recordings (`toHaveValue`, `toMatchAriaSnapshot`, TS/Python) into `sfPage` TypeScript and quarantine mutations |
| `npm run qa:diff -- --objects Account,Contact [--regenerate]` | Detect org metadata drift and optionally regenerate only changed objects |
| `npm run explore` / `explore:metadata` / `explore:flow` / `explore:tabs` | Inspect live DOM selectors, object metadata, flows, and tabs |

#### Execution, Reporting & Hygiene
| Command | Purpose |
|---|---|
| `npm run qa:run -- [--tests PATH] [--objects Account] [--auth-mode direct\|login-as] [--read-only] [--allow-mutations] [--report-all] [--tcr] [--junit] [--no-infra-retry] [--shard i/N] [--blob] [--e2e-url URL] [--jira KEY] [--headed\|--headless] [--last-failed] [--json]` | Run Playwright suite with `ZERO-RUN=FAIL`, infra-only auto-retry, sharding, RCA, Excel, Word TCR, and hygiene gate |
| `npm run qa:merge-reports` | Merge sharded `blob-report/*.zip` files into unified HTML + JSON reports |
| `npm run qa:tcr -- --story JIRA-1234 [--results FILE] [--blank templates/Blank.docx] [--out-dir reports] [--json]` | Build formatted landscape Word `.docx` TCR + `tcr-summary.json` |
| `npm run qa:validate [-- --offline]` | Check stale org metadata references and run static anti-reward-hacking lint |
| `npm run qa:validate-run -- --tcr FILE [--summary FILE] [--work-dir DIR] [--rubric] [--json]` | Post-run sign-off hygiene gate (secret scan, blank PASS comments, screenshot manifest, template hash) |
| `npm run qa:stats` | Suite counts by object/persona/tag, uncovered flows, and runtime estimates |
| `npm run qa:cleanup [-- --all] [--force-default-prefix] [--all-users]` | Clean up `QA_PREFIX`-scoped records and expired artifacts |
| `npm run lint:repo [-- --json]` | Offline repo scanner blocking real Org IDs, Salesforce hosts, secrets, and private keys |

</details>

<details>
<summary><strong>Configuration Reference (<code>config/qa.config.json</code> &amp; Authentication Priority)</strong></summary>

#### Authentication Priority (`utils/auth.ts`)
1. **`sf` CLI alias (Primary — zero Connected App required):** Set `E2E_ADMIN_ALIAS` in `.env` and `alias` in `personas.json` (gitignored).
2. **JWT Bearer Flow (CI/CD & headless multi-persona):** Set `E2E_JWT_CLIENT_ID`, `E2E_JWT_INSTANCE_URL`, `E2E_JWT_USERS`, and either `E2E_JWT_KEY_FILE` (local) or `E2E_JWT_KEY_STRING` (CI secret). Use `npm run qa:bootstrap -- --jwt-wizard` to generate the RSA keypair and Connected App XML.
3. **Serial Admin Login As (`--auth-mode login-as`):** Uses one Admin session + Salesforce `Setup -> Login Access Policies -> Administrators Can Log in as Any User`. Forces `workers = 1` and verifies the exact-name banner before every test.
4. **Target A Local LWC Preview (`--e2e-url http://localhost:3333`):** Loopback-only mode using `lwcPage` — zero Salesforce auth or seeding.

#### Shared Configuration (`config/qa.config.json`)
| Key | Default | Purpose |
|---|---|---|
| `defaultMode` | `"headed"` | `"headed"` or `"headless"` (forced `"headless"` when `CI=true`) |
| `browserChannel` | `"chrome"` | `"chrome"` or `"msedge"` (`PLAYWRIGHT_BROWSER_CHANNEL`, or `PLAYWRIGHT_CHROME_PATH` for custom binary) |
| `authMode` | `"direct"` | `"direct"` or `"login-as"` |
| `reportMode` | `"failures-only"` | `"failures-only"` or `"full-signoff"` |
| `junitReport` | `false` | Emit JUnit XML (`test-results/junit-results.xml`, or `--junit` / `QA_JUNIT_REPORT=true`) |
| `extraReporters` | `[]` | Additional Playwright reporter entries (`string` or `[name, options]`) |
| `screenshotMaskSelectors` | `[]` | CSS selectors masked in every screenshot (`QA_SCREENSHOT_MASK_SELECTORS`) |
| `readOnly` | `false` | Disable seeding and block mutating fixture calls |
| `allowMutations` | `false` | Explicit opt-in required for temporary Permission Set assignments and Data Tree imports |
| `infraRetryOnly` | `true` | Retry only infra-`BLOCKED` tests once; never retry genuine `FAIL` |
| `runPrecheck` | `true` | Run API preflight before browser tests in `qa:run` |
| `defaultEvidence` | `"normal"` | `"light"`, `"normal"`, or `"full"` |
| `defaultWorkers` | `1` | Default Playwright worker count (forced `1` under `login-as`) |
| `defaultObjects` | `["Account", "Contact"]` | Objects scanned when `--objects` is omitted |
| `maxFields` | `40` | Cap on positive FLS field checks per persona per object |
| `dynamicFormsObjects` | `[]` | Manual Dynamic Forms override list (supplemented by Tooling API `FlexiPage` parsing) |
| `seedOverrides` | `{}` | Per-object payload overrides for custom triggers/VRs during seeding |

</details>

<details>
<summary><strong>Standardized Exit Codes (0, 1, 2, 3, 4)</strong></summary>

| Exit Code | Meaning |
|---|---|
| `0` | All executed tests `PASS` or `NOT APPLICABLE` (`testsRan > 0`). |
| `1` | Test failure (`FAIL` / `BLOCKED` / missing screenshots), validation/hygiene failure, or `ZERO-RUN=FAIL`. |
| `2` | Config/CLI error, empty/unallowlisted org, invalid `--shard`, or missing soft-cap/mutation confirmation. |
| `3` | Critical Abort (mid-run org mismatch, admin auth loss, secret exposure, bulk data anomaly). |
| `4` | Fail-Closed Production Block (target org is Production or unverified). |

</details>

<details>
<summary><strong>Troubleshooting Guide</strong></summary>

| Issue | Solution |
|---|---|
| `Exit 4` (Production Block) | `org-guard` detected a Production org. Point `E2E_ADMIN_ALIAS` / `.env` to an approved sandbox. |
| `Exit 2` (Empty or Unallowlisted Org) | Run `npm run qa:bootstrap -- --org-id <ID> --host <HOST>` to enroll the sandbox in `~/.sf-qa-automation/allowlist.json`. |
| `ZERO-RUN=FAIL` (Exit 1) | Test path matched 0 executed tests or all tests were skipped. Check `--tests` path and persona scoping. |
| Linux host without `/opt/google/chrome/chrome` | Set `PLAYWRIGHT_CHROME_PATH` to your Chrome/Chromium binary (e.g. Playwright's cached Chromium). |
| Login As bounces to Insufficient Privileges | Enable `Setup -> Login Access Policies -> Administrators Can Log in as Any User` in the sandbox. |
| Custom trigger blocks record seeding | Run `npm run qa:precheck -- --objects YourObj__c --suggest-overrides` and add `seedOverrides` to `config/qa.config.json`. |
| Non-English user language error | Test users must use English (`en_*`) `LanguageLocaleKey` (`en_US` `LocaleSidKey` recommended for `ScreenFlow.fillDate()`). |
| `qa:merge-reports` hangs on Node 26 | Use Node.js 22 LTS (matching `.github/workflows/ci.yml`). |

</details>

---

## 🔒 Security & Privacy

Built for regulated enterprise sandboxes (full threat model in [SECURITY.md](SECURITY.md)):

- **Zero-disk-cookie auth & CI trace hygiene:** Browser sessions stay strictly in memory; Playwright `trace` is forced `'off'` in CI so `Cookie: sid=...` headers cannot leak into uploaded artifacts. Main-process admin JWT tokens are revoked in non-sharded `globalTeardown`.
- **PII/PHI masking:** Configure global `screenshotMaskSelectors` in `config/qa.config.json` or pass per-call `{ mask: [locator] }` to `sfPage.screenshot()`. Keep CI artifact retention short (`7` days default).
- **AI Assistant Guardrails:** Includes [AGENTS.md](AGENTS.md) with explicit exit codes, CLI conventions, and strict "never" rules for Cursor, Antigravity, Claude Code, and Codex.

---

## 🤝 Contributing

Contributions are welcome! Please read [CONTRIBUTING.md](CONTRIBUTING.md) and [SECURITY.md](SECURITY.md) before opening a PR.

- **Salesforce Release Selector Fixes:** Hit a broken Lightning selector in a Spring/Summer/Winter preview sandbox? Open a **Salesforce Selector Breakage** issue or PR.
- **Cloud & Managed Package Support:** Baseline generation (`qa:generate`) already works on any managed-package sObject. If you want dedicated Page Objects or quirk guides for **Service Cloud, CPQ (`SBQQ`), Field Service (`FSL`), OmniStudio, Health Cloud, or Experience Cloud**, open a **Cloud or Installed Package Support Request** issue so we can prioritize opt-in community packs based on real demand.

---

## 📄 License

Distributed under the **[Apache License 2.0](LICENSE)**.
