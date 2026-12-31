import { defineConfig } from '@playwright/test';

/**
 * Lightweight zero-org config used exclusively by `npm run qa:merge-reports`
 * to merge sharded Playwright `blob-report/*.zip` archives into one unified HTML + JSON report.
 */
export default defineConfig({
  reporter: [
    ['html', { outputFolder: process.env.QA_MERGED_HTML_DIR || 'reports/html', open: 'never' }],
    ['json', { outputFile: process.env.QA_MERGED_JSON_FILE || 'test-results/merged-results.json' }],
  ],
});
