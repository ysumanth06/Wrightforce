/**
 * Safe RPI Feature Reader (adapted from `sf-qa-tcr` `rpi.py`).
 * Reads ONLY `.flow/features/<slug>/spec.md` and `tasks.md`, never writes,
 * enforces slug regex, symlink/path-escape protection, 1 MB file cap, and secret redaction.
 */

import * as fs from 'fs';
import * as path from 'path';
import { extractJiraKeys, extractReferencedObjects } from './story-parser';
import { redactSecrets } from '../utils/redact';

export const RPI_SLUG_RE = /^[a-z0-9][a-z0-9._-]*$/;
export const MAX_RPI_FILE_BYTES = 1_048_576; // 1 MB

export type AcceptanceCheckKind = 'ui_candidate' | 'non_ui' | 'unclear';

export interface RpiAcceptanceCheck {
  id: string;
  text: string;
  kind: AcceptanceCheckKind;
}

export interface ParsedRpiFeature {
  slug: string;
  tldr: string;
  jiraKeys: string[];
  requirementIds: string[];
  acceptanceChecks: RpiAcceptanceCheck[];
  scenarios: string[];
  objects: string[];
  warnings: string[];
}

const UI_KEYWORDS_RE =
  /\b(page|layout|field|button|modal|tab|toast|screen|flow|lwc|lightning|visible|hidden|display|render|picklist|form|label|banner|click|badge|section|related list|list view)\b/i;

const NON_UI_KEYWORDS_RE =
  /\b(batch apex|queueable|scheduled job|callout|webhook|rest api|soap|platform event|trigger bulk|200 records|code coverage|apex unit test|metadata deploy|permission set xml|custom metadata)\b/i;

export function classifyAcceptanceCheck(text: string): AcceptanceCheckKind {
  const hasUi = UI_KEYWORDS_RE.test(text);
  const hasNonUi = NON_UI_KEYWORDS_RE.test(text);
  if (hasUi && !hasNonUi) return 'ui_candidate';
  if (hasNonUi && !hasUi) return 'non_ui';
  if (hasUi && hasNonUi) return 'ui_candidate';
  return 'unclear';
}

export function validateRpiSlug(slug: string): string {
  const clean = (slug || '').trim();
  if (!RPI_SLUG_RE.test(clean) || clean.includes('..')) {
    throw new Error(`Invalid RPI feature slug "${slug}". Must match ${RPI_SLUG_RE.source}.`);
  }
  return clean;
}

function readContainedFile(rootDir: string, targetPath: string): string {
  if (!fs.existsSync(targetPath)) return '';
  const realRoot = fs.realpathSync(rootDir);
  const realTarget = fs.realpathSync(targetPath);
  if (!realTarget.startsWith(realRoot + path.sep) && realTarget !== realRoot) {
    throw new Error(`Refused symlink/path escape outside project root: "${targetPath}"`);
  }
  const stat = fs.statSync(realTarget);
  if (stat.size > MAX_RPI_FILE_BYTES) {
    throw new Error(`RPI file exceeds 1 MB cap (${stat.size} bytes): "${targetPath}"`);
  }
  return redactSecrets(fs.readFileSync(realTarget, 'utf8'));
}

function extractLevel2Section(md: string, headingName: string): string {
  const re = new RegExp(`^##\\s+${headingName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\s*$`, 'im');
  const m = md.match(re);
  if (!m || m.index === undefined) return '';
  const start = m.index + m[0].length;
  const next = md.slice(start).search(/^##\s+/m);
  return (next === -1 ? md.slice(start) : md.slice(start, start + next)).trim();
}

function parseNestedBullets(sectionText: string): string[] {
  const items: string[] = [];
  for (const line of sectionText.split(/\r?\n/)) {
    const topMatch = line.match(/^[-*]\s+(.+)$/);
    if (topMatch) {
      items.push(topMatch[1].trim());
    } else if (/^\s{2,}[-*]\s+/.test(line) && items.length > 0) {
      items[items.length - 1] += ` ${line.trim()}`;
    }
  }
  return items;
}

export function listRpiFeatures(projectRoot: string): string[] {
  const featuresDir = path.join(path.resolve(projectRoot), '.flow', 'features');
  if (!fs.existsSync(featuresDir)) return [];
  return fs
    .readdirSync(featuresDir, { withFileTypes: true })
    .filter((e) => e.isDirectory() && RPI_SLUG_RE.test(e.name))
    .map((e) => e.name)
    .sort();
}

export function readRpiFeature(projectRoot: string, slug: string): ParsedRpiFeature {
  const validSlug = validateRpiSlug(slug);
  const root = path.resolve(projectRoot);
  const featureDir = path.join(root, '.flow', 'features', validSlug);

  if (!fs.existsSync(featureDir)) {
    throw new Error(`RPI feature directory not found: ${featureDir}`);
  }

  const specMd = readContainedFile(root, path.join(featureDir, 'spec.md'));
  const tasksMd = readContainedFile(root, path.join(featureDir, 'tasks.md'));
  const combined = `${specMd}\n${tasksMd}`;

  const tldr = extractLevel2Section(specMd, 'tl;dr') || extractLevel2Section(specMd, 'TL;DR');
  const checksRaw =
    extractLevel2Section(specMd, 'acceptance checks') ||
    extractLevel2Section(tasksMd, 'acceptance checks');
  const scenariosRaw =
    extractLevel2Section(specMd, 'key scenarios') ||
    extractLevel2Section(tasksMd, 'key scenarios');

  const checkBullets = parseNestedBullets(checksRaw);
  const acceptanceChecks: RpiAcceptanceCheck[] = checkBullets.map((text, idx) => {
    const idMatch = text.match(/^(AC-\d+)[:.\s]+(.+)$/i);
    const id = idMatch ? idMatch[1].toUpperCase() : `AC-${idx + 1}`;
    const body = idMatch ? idMatch[2].trim() : text;
    return { id, text: body, kind: classifyAcceptanceCheck(body) };
  });

  const scenarios = parseNestedBullets(scenariosRaw);
  const jiraKeys = extractJiraKeys(combined);
  const requirementIds = [...new Set([...combined.matchAll(/\b(REQ-[A-Z0-9_-]+)\b/g)].map((m) => m[1]))];
  const objects = extractReferencedObjects(combined);

  const warnings: string[] = [];
  if (acceptanceChecks.length === 0) warnings.push('No acceptance checks found under "## Acceptance Checks".');
  if (jiraKeys.length === 0) warnings.push('No Jira key detected.');
  if (requirementIds.length === 0) warnings.push('No REQ-* identifier detected.');

  return {
    slug: validSlug,
    tldr,
    jiraKeys,
    requirementIds,
    acceptanceChecks,
    scenarios,
    objects,
    warnings,
  };
}
