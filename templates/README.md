# TCR Templates

Place your company-approved `Blank TCR Report.docx` here if using `npm run qa:tcr`.

Safety rules enforced by `reporters/tcr-docx-reporter.ts`:
- `Blank TCR Report.docx` is **never modified** in place (SHA-256 hash verified by `npm run qa:validate-run`).
- Generated reports are written to `reports/` (or `--out-dir`) as `<story> QA TCR - MM-DD-YYYY.docx` with automatic `v2`/`v3` collision suffixes.
