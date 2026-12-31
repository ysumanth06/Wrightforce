# Contributing to Wrightforce

Thank you for contributing! This framework is designed around **fail-closed Salesforce org safety**, **zero-disk-cookie authentication**, and **deterministic Playwright tests**. Please review these rules before opening a PR.

## Local Setup & Verification

```bash
npm ci
npm run typecheck && npm run test:unit && npm run lint:specs && npm run lint:repo
```

All four checks run automatically in `.github/workflows/ci.yml` on every pull request and require **zero Salesforce org access or browser launch**.

## Non-Negotiable Safety & Hygiene Rules

1. **Zero org data or secrets in commits/PRs:**
   - Never commit real Salesforce Org IDs (`00D...`), My Domain / Experience Cloud hosts (`*.my.salesforce.com`, `*.my.site.com`), usernames, customer record names, tokens, `frontdoor.jsp` URLs, or private keys.
   - Use only clearly synthetic placeholders (`00DXXXXXXXXXXXXXXX`, `example--qa.sandbox.my.salesforce.com`, `acme--qa.sandbox.my.salesforce.com`) in docs and unit tests.
   - `npm run lint:repo` enforces this check in CI.
2. **Respect fail-closed safety guarantees (`SECURITY.md`):**
   - Never bypass `utils/org-guard.ts`, write `storageState` cookies to disk, or enable mutations under `--read-only`.
   - Security-sensitive paths (`utils/org-guard.ts`, `utils/auth.ts`, `utils/login-as.ts`, `utils/redact.ts`, `fixtures/`, `.github/workflows/`) require maintainer approval via `.github/CODEOWNERS`.
3. **Zero anti-reward-hacking shortcuts:**
   - Do not add `waitForTimeout()`, unannotated `test.skip()` / `test.fixme()`, or assertion-free specs (`npm run lint:specs` will fail).
   - Do not edit files in `tests/generated/` directly; update the generator in `generators/` and add mocked unit tests in `tests/unit/`.

## What Contributions Are Most Welcome

- **Salesforce release selector fixes:** Lightning UI changes three times a year (Spring/Summer/Winter). Use the **Salesforce Selector Breakage** issue template or open a PR updating `page-objects/` / `utils/selectors.ts` with the affected Salesforce release noted.
- **Page Object & utility improvements:** Deterministic waits, Shadow DOM / iframe helpers, LWC Dynamic Forms edge cases, and Flow/Report/Console improvements with unit tests.
- **Cloud & Managed Package demand / proposals:** If you use Service Cloud, CPQ (`SBQQ`), Field Service (`FSL`), OmniStudio, Health Cloud, or Experience Cloud, open a **Cloud / Package Pack Request** issue to share which selectors and quirks hurt most. Once community demand is clear, we will introduce an opt-in `packs/` extension model.

## Pull Request Process

1. Fork the repository and create a focused branch (`fix/...`, `feat/...`, `docs/...`).
2. Add or update unit tests in `tests/unit/` covering positive, negative, and boundary cases.
3. Run `npm run typecheck && npm run test:unit && npm run lint:specs && npm run lint:repo`.
4. Fill out the PR template checklist. If your change was verified against a real sandbox, attach only a **redacted** summary (never raw org URLs, tokens, or screenshots containing PII/PHI).

## License

By submitting a contribution, you agree that your work will be licensed under the **Apache License 2.0** (see [LICENSE](LICENSE)).
