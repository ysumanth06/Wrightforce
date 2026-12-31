## Summary

<!-- Describe what this PR changes and why. -->

## Verification

- [ ] `npm run typecheck` passes
- [ ] `npm run test:unit` passes
- [ ] `npm run lint:specs` passes
- [ ] `npm run lint:repo` passes

## Safety & Hygiene Checklist

- [ ] **No org data or secrets:** Zero real Org IDs (`00D...`), My Domain/Site hosts, usernames, customer records, tokens, or private keys in diff or comments.
- [ ] **Core safety preserved:** Respects `org-guard`, `--read-only`, `--allow-mutations`, `QA_PREFIX`, cleanup manifest, and zero-disk-cookie auth (`SECURITY.md`).
- [ ] **Deterministic tests:** No `waitForTimeout()`, no unannotated `test.skip()` / `test.fixme()`, and unit tests cover new or changed behavior.
- [ ] **Live sandbox evidence (if applicable):** Only a redacted summary is attached (no screenshots with PII/PHI, no raw `frontdoor.jsp` or org URLs).
