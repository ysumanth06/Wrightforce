import { execFileSync } from 'child_process';
import * as fs from 'fs';
import * as path from 'path';
import { containsSecretPattern, redactSecrets } from '../utils/redact';

export interface RepoFileInput {
  filePath: string;
  content: string;
}

export interface RepoHygieneIssue {
  file: string;
  line: number;
  kind: 'secret' | 'org_id' | 'sf_host' | 'private_key';
  message: string;
}

const BINARY_EXTENSIONS = new Set([
  '.png',
  '.jpg',
  '.jpeg',
  '.gif',
  '.webp',
  '.ico',
  '.docx',
  '.xlsx',
  '.zip',
  '.pdf',
  '.woff',
  '.woff2',
  '.ttf',
  '.eot',
]);

const SKIPPED_FILES = new Set(['package-lock.json']);

const PLACEHOLDER_HOST_PREFIXES = new Set([
  'example',
  'mycompany',
  'company',
  'mydomain',
  'acme',
  'contoso',
  'sandbox',
  'yourorg',
  'yourcompany',
  'demo',
  'org',
  'test',
  'sample',
  'other',
  'x',
]);

const GENERIC_SF_SUFFIX_HOSTS = new Set([
  'login.salesforce.com',
  'test.salesforce.com',
  'dev-ed.my.salesforce.com',
  'develop.my.salesforce.com',
]);

const ORG_ID_RE = /\b00D[a-zA-Z0-9]{12}(?:[a-zA-Z0-9]{3})?\b/g;

const SF_HOST_RE =
  /\b([a-zA-Z0-9](?:[a-zA-Z0-9-]*[a-zA-Z0-9])?(?:\.[a-zA-Z0-9-]+)*\.(?:my\.salesforce\.com|my\.site\.com|lightning\.force\.com|visualforce\.com|salesforce-setup\.com))\b/gi;

const REAL_PEM_RE =
  /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\r\n]+([A-Za-z0-9+/=\r\n]{100,})-----END [A-Z0-9 ]*PRIVATE KEY-----/g;

const ANY_PEM_RE =
  /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z0-9 ]*PRIVATE KEY-----/g;

export function isUnitTestFile(relPath: string): boolean {
  const norm = relPath.replace(/\\/g, '/').replace(/^\.\//, '');
  return norm.startsWith('tests/unit/');
}

export function isPlaceholderOrgId(orgId: string): boolean {
  return /^00D(?:X{12}|X{15}|0{12}|0{15}|0{12}AAA)$/i.test(orgId);
}

export function isPlaceholderSalesforceHost(rawHost: string): boolean {
  const host = rawHost.trim().toLowerCase();
  if (!host) return true;
  if (GENERIC_SF_SUFFIX_HOSTS.has(host)) return true;
  if (host.endsWith('.invalid')) return true;

  const firstLabel = host.split('.')[0] || '';
  if (PLACEHOLDER_HOST_PREFIXES.has(firstLabel)) return true;

  // Handle sandbox My Domain form like `acme--qa` or `mycompany-dev-ed`
  const basePrefix = firstLabel.split(/--|-/)[0] || '';
  return PLACEHOLDER_HOST_PREFIXES.has(basePrefix);
}

/**
 * Strip clearly non-secret code/doc template placeholders (ellipsis, template vars, or empty
 * key=value examples in Markdown prose) before running static secret pattern detection, while
 * keeping real literal tokens, session IDs, Bearer headers, and frontdoor URLs intact.
 */
function stripDocTemplateTokens(line: string): string {
  const placeholderVal = String.raw`(?:\$\{[^}]+\}|\{[^}]+\}|<[^>]+>|\.{2,}|\[REDACTED\])`;
  const frontdoorTemplateRe = new RegExp(
    String.raw`(?:\/secur\/)?frontdoor\.jsp\?sid=(?:${placeholderVal}[^\s"'` + '`' + String.raw`<>]*|(?=[` + '`' + String.raw`'"\s]|$))`, // qa-allow-placeholder
    'gi',
  );
  const kvTemplateRe = new RegExp(
    String.raw`\b(?:sid|access_token|refresh_token|client_secret|authorization)=(?:${placeholderVal}|(?=[` + '`' + String.raw`'"\s,;:.)]|$))`,
    'gi',
  );
  return line.replace(frontdoorTemplateRe, '').replace(kvTemplateRe, '');
}

/**
 * Pure static repository hygiene scanner for public open-source releases and PRs.
 * Catches accidental commits of:
 *  - Secrets / tokens / frontdoor URLs (reusing `utils/redact.ts`)
 *  - Bare 15/18-character Salesforce Org IDs (`00D...`) outside allowlisted placeholders
 *  - Real Salesforce My Domain / Experience Cloud / Lightning hosts outside example domains
 *  - PEM private key blocks (even inside `tests/unit/`)
 */
export function scanRepoContentForLeaks(files: readonly RepoFileInput[]): RepoHygieneIssue[] {
  const issues: RepoHygieneIssue[] = [];

  for (const { filePath, content } of files) {
    const unitFile = isUnitTestFile(filePath);

    // 1. Multiline PEM private key detection
    const pemRe = unitFile ? REAL_PEM_RE : ANY_PEM_RE;
    pemRe.lastIndex = 0;
    let pemMatch: RegExpExecArray | null;
    while ((pemMatch = pemRe.exec(content)) !== null) {
      const lineNum = content.slice(0, pemMatch.index).split(/\r?\n/).length;
      const lineText = content.split(/\r?\n/)[lineNum - 1] || '';
      if (/qa-allow-placeholder/i.test(lineText)) continue;
      issues.push({
        file: filePath,
        line: lineNum,
        kind: 'private_key',
        message: 'Detected PEM private key block in tracked file.',
      });
    }

    const lines = content.split(/\r?\n/);
    for (let i = 0; i < lines.length; i++) {
      const line = lines[i];
      if (/qa-allow-placeholder/i.test(line)) continue;
      const lineNum = i + 1;

      // 2. Non-unit files: check for secrets/tokens and non-placeholder bare Org IDs
      if (!unitFile) {
        const sanitizedForTemplates = stripDocTemplateTokens(line);
        if (containsSecretPattern(sanitizedForTemplates)) {
          issues.push({
            file: filePath,
            line: lineNum,
            kind: 'secret',
            message: `Detected secret/token pattern: ${redactSecrets(line).trim().slice(0, 120)}`,
          });
        }

        ORG_ID_RE.lastIndex = 0;
        let idMatch: RegExpExecArray | null;
        while ((idMatch = ORG_ID_RE.exec(line)) !== null) {
          const candidate = idMatch[0];
          if (!isPlaceholderOrgId(candidate)) {
            issues.push({
              file: filePath,
              line: lineNum,
              kind: 'org_id',
              message: `Detected non-placeholder Salesforce Org ID ("${candidate.slice(0, 6)}..."). Use 00DXXXXXXXXXXXXXXX in docs/examples.`,
            });
          }
        }
      }

      // 3. All tracked files (including tests/unit/): block non-placeholder Salesforce hosts
      SF_HOST_RE.lastIndex = 0;
      let hostMatch: RegExpExecArray | null;
      while ((hostMatch = SF_HOST_RE.exec(line)) !== null) {
        const host = hostMatch[1];
        if (!isPlaceholderSalesforceHost(host)) {
          issues.push({
            file: filePath,
            line: lineNum,
            kind: 'sf_host',
            message: `Detected non-placeholder Salesforce host ("${host}"). Use an example domain such as example--qa.sandbox.my.salesforce.com.`,
          });
        }
      }
    }
  }

  return issues;
}

export function listTrackedTextFiles(rootDir: string): string[] {
  const raw = execFileSync('git', ['ls-files', '--cached', '--others', '--exclude-standard', '-z'], {
    cwd: rootDir,
    encoding: 'utf8',
    maxBuffer: 10 * 1024 * 1024,
  });

  return raw
    .split('\0')
    .map((entry) => entry.trim())
    .filter(Boolean)
    .filter((relPath) => {
      const base = path.basename(relPath);
      if (SKIPPED_FILES.has(base)) return false;
      const ext = path.extname(relPath).toLowerCase();
      if (BINARY_EXTENSIONS.has(ext)) return false;
      return fs.existsSync(path.join(rootDir, relPath));
    })
    .sort();
}

function main(): void {
  const jsonOutput = process.argv.includes('--json');
  const rootDir = path.resolve(__dirname, '..');
  const relPaths = listTrackedTextFiles(rootDir);

  const inputs: RepoFileInput[] = relPaths.map((relPath) => ({
    filePath: relPath,
    content: fs.readFileSync(path.join(rootDir, relPath), 'utf8'),
  }));

  const issues = scanRepoContentForLeaks(inputs);

  if (jsonOutput) {
    console.log(
      JSON.stringify(
        {
          passed: issues.length === 0,
          filesScanned: inputs.length,
          issueCount: issues.length,
          issues,
        },
        null,
        2,
      ),
    );
  } else if (issues.length === 0) {
    console.log(`✅ Repository org-data & secret hygiene check passed (${inputs.length} tracked files scanned).`);
  } else {
    console.error(`❌ Repository hygiene check found ${issues.length} issue(s):\n`);
    for (const issue of issues) {
      console.error(`  [${issue.file}:${issue.line}] (${issue.kind}) ${issue.message}`);
    }
  }

  if (issues.length > 0) {
    process.exit(1);
  }
}

if (require.main === module) {
  main();
}
