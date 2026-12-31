# AGENTS.md — Wrightforce (IDE-Agnostic Command & Safety Guide)

This repository is a TypeScript / Playwright metadata-driven Salesforce QA automation framework usable from any terminal or AI assistant (Cursor, Claude Code, Antigravity, Codex, CI).

## Core Commands

| Command | Purpose |
|---|---|
| `npm run qa:bootstrap [-- --org-id <ID> --host <HOST>] [--jwt-wizard]` | Initialize local workspace, enroll approved sandbox allowlist outside git (`~/.sf-qa-automation/allowlist.json`), optionally generate RSA certs + Connected App XML. |
| `npm run qa:verify -- [--target-org ALIAS] [--json]` | Fail-closed org check: confirms non-Production sandbox and allowlist match. |
| `npm run qa:doctor` | Read-only environment, Chrome, allowlist, and persona health check. |
| `npm run qa:users -- [--record label=Id] [--mode sample\|exhaustive] [--confirm-count N] [--justification "..."] [--write-personas] [--json]` | Discover active `%Test%` users, query `UserRecordAccess`, deduplicate by access path (`Profile \| PS \| PSG`), enforce >10 / >20 soft caps. |
| `npm run qa:precheck -- --objects Account,Contact [--read-only] [--suggest-overrides]` | API preflight per UI-capable persona (describe vs effective permissions, LWC Debug Mode warning, optional seed override suggestion). |
| `npm run qa:generate -- --objects Account,Contact [--refresh] [--dry-run]` | Auto-generate 14 metadata-driven baseline test suites in `tests/generated/`. |
| `npm run qa:story -- --file <story.md> \| --rpi-feature <slug> [--sprint sprint-25] [--dry-run]` | Generate native TypeScript `sfPage` specs in `tests/custom/` from Markdown stories or `.flow/features/` RPI specs. |
| `npm run qa:run -- [--tests PATH] [--auth-mode direct\|login-as] [--read-only] [--allow-mutations] [--report-all] [--shard i/N] [--blob] [--e2e-url http://localhost:3333] [--jira KEY] [--headless] [--json]` | Run Playwright suite with `ZERO-RUN=FAIL`, auto infra-only retry, optional sharding/blob reporting, RCA, and Excel/TCR reporting. |
| `npm run qa:merge-reports` | Merge sharded Playwright `blob-report/*.zip` artifacts into one unified HTML + JSON report. |
| `npm run qa:record -- [--out tests/custom/rec.spec.ts] [--persona Admin] [--login-as-user-id ID --login-as-name "Test User"] [--e2e-url http://localhost:3333]` | Record in headed Chrome authenticated strictly in memory; with `--out`, auto-captures & converts to `sfPage` TS on browser close (falls back to Inspector if unavailable). |
| `npm run qa:convert -- (--input recorded.ts \| --stdin) [--out tests/custom/rec.spec.ts]` | Convert recorded assertions (including `toHaveValue` & `toMatchAriaSnapshot`) to `sfPage` TypeScript and quarantine mutating actions for manual review. |
| `npm run qa:tcr -- --story JIRA-1234 [--blank templates/Blank.docx] [--json]` | Build formatted landscape Word `.docx` TCR + `tcr-summary.json`. |
| `npm run qa:validate [-- --offline]` | Check stale org metadata references and run static anti-reward-hacking lint (`test.skip`, `test.fixme`, `waitForTimeout`, empty tests). |
| `npm run qa:validate-run -- --tcr FILE [--summary FILE] [--work-dir DIR] [--rubric] [--json]` | Post-run sign-off hygiene gate (secret scan, blank PASS comments, screenshot manifest, template hash). |
| `npm run typecheck && npm run test:unit && npm run lint:specs` | Fast zero-org / zero-browser verification suite (also run in `.github/workflows/ci.yml`). |

## Standardized Exit Codes

- `0` — All tests `PASS` or `NOT APPLICABLE` (`testsRan > 0`).
- `1` — Test failure (`FAIL` / `BLOCKED` / missing screenshots), validation failure, or `ZERO-RUN=FAIL`.
- `2` — Config/CLI error, empty allowlist, unallowlisted org, or missing non-interactive soft-cap/mutation confirmation flag.
- `3` — Critical Abort (org mismatch mid-run, admin auth loss, secret exposure, admin restore exhausted, unexpected bulk data change).
- `4` — Fail-Closed Production Block (target org is Production or unverified).

## Strict "Never" Rules for AI Assistants

1. **Never bypass `org-guard` or enroll Production orgs.** Always run `qa:verify` before touching a new org.
2. **Never read, print, commit, or paste secrets/tokens.** Never instruct users to run `sf org display --json` in shared terminals. Never save `storageState` cookies to disk.
3. **Never write Org IDs, My Domain hosts, credentials, or real customer record names into committed repository files.**
4. **Never auto-confirm HC-7 soft caps (>10 / >20 users) or `--allow-mutations` without explicit user approval.**
5. **Never hide failures** using `test.skip`, `test.fixme`, `waitForTimeout`, or retrying genuine assertion failures.
6. **Never edit files inside `tests/generated/` directly** — re-run `npm run qa:generate` instead. Write feature specs as native TypeScript in `tests/custom/`.
7. **Always use `--json` when scripting CLIs**, and always run `npm run typecheck && npm run test:unit && npm run lint:specs` after framework changes.
