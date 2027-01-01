/**
 * Markdown Story Parser (adapted from Sf-Spec-Kit `story-parser.ts`).
 * Parses Jira / sprint user stories (GWT Acceptance Criteria, Security & Access Matrix,
 * Positive/Negative/Bulk test bullets, and referenced Salesforce metadata) into structured
 * inputs for native TypeScript Playwright spec generation.
 */

import * as fs from 'fs';
import { redactSecrets } from '../utils/redact';

export interface AcceptanceCriterion {
  id: string;
  given: string;
  when: string;
  then: string;
  raw: string;
}

export interface SecurityMatrixEntry {
  persona: string;
  profile: string;
  objectAccess: string;
  fieldAccess: string;
  expectedResult: 'ALLOW' | 'DENY';
}

export interface StoryTestCase {
  type: 'positive' | 'negative' | 'bulk';
  description: string;
  relatedAC?: string;
}

export interface ParsedStory {
  storyId: string;
  title: string;
  description: string;
  acceptanceCriteria: AcceptanceCriterion[];
  securityMatrix: SecurityMatrixEntry[];
  testCases: StoryTestCase[];
  objects: string[];
  flows: string[];
  lwcComponents: string[];
}

const EXCLUDED_JIRA_PREFIXES = new Set([
  'AC', 'REQ', 'NFR', 'CAP', 'ADR', 'RES', 'CHG', 'HC', 'TC',
  'PHI', 'UTF', 'SHA', 'ISO', 'TLS', 'SSL', 'RFC', 'CVE', 'POS', 'NEG', 'BLK',
]);

function extractSection(content: string, heading: string): string {
  const headingPattern = new RegExp(
    `^#{1,4}\\s+${heading.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\s*$`,
    'im',
  );
  const match = content.match(headingPattern);
  if (!match || match.index === undefined) return '';

  const startIdx = match.index + match[0].length;
  const nextHeading = content.slice(startIdx).search(/^#{1,4}\s+/m);
  const endIdx = nextHeading === -1 ? content.length : startIdx + nextHeading;
  return content.slice(startIdx, endIdx).trim();
}

export function extractJiraKeys(content: string): string[] {
  const keys = new Set<string>();
  const re = /\b([A-Z]{2,10})-(\d{1,6})\b/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(content)) !== null) {
    if (!EXCLUDED_JIRA_PREFIXES.has(m[1])) {
      keys.add(`${m[1]}-${m[2]}`);
    }
  }
  return [...keys];
}

export function extractStoryId(content: string): string {
  const jiraKeys = extractJiraKeys(content);
  if (jiraKeys.length > 0) return jiraKeys[0];

  const tsMatch =
    content.match(/task[_\s]story[_\s](\d+)/i) ||
    content.match(/TS-(\d+)/i) ||
    content.match(/Story[:\s]+(\d+)/i);
  return tsMatch ? `TS-${tsMatch[1].padStart(2, '0')}` : 'STORY-01';
}

export function parseAcceptanceCriteria(content: string): AcceptanceCriterion[] {
  const acSection =
    extractSection(content, 'Acceptance Criteria') ||
    extractSection(content, 'Detailed Acceptance Criteria') ||
    extractSection(content, 'Acceptance Checks');
  if (!acSection) return [];

  const criteria: AcceptanceCriterion[] = [];
  let acIndex = 1;

  const gwt = acSection.matchAll(
    /(?:AC-?\d+[:.\s]+)?(?:\*\*)?Given(?:\*\*)?[:\s]+(.+?)[\n\r]+\s*(?:\*\*)?When(?:\*\*)?[:\s]+(.+?)[\n\r]+\s*(?:\*\*)?Then(?:\*\*)?[:\s]+(.+?)(?=\r?\n\s*(?:\r?\n|AC-?\d+|(?:\*\*)?Given|#{1,4}\s)|$)/gis,
  );

  for (const m of gwt) {
    criteria.push({
      id: `AC-${acIndex++}`,
      given: m[1].trim(),
      when: m[2].trim(),
      then: m[3].trim(),
      raw: m[0].trim(),
    });
  }

  if (criteria.length === 0) {
    for (const b of acSection.matchAll(/^[-*]\s+(.+)$/gm)) {
      const text = b[1].trim();
      const idMatch = text.match(/^(AC-\d+)[:.\s]+(.+)$/i);
      criteria.push({
        id: idMatch ? idMatch[1].toUpperCase() : `AC-${acIndex}`,
        given: 'Authenticated test persona in approved sandbox',
        when: 'User performs the story workflow',
        then: idMatch ? idMatch[2].trim() : text,
        raw: text,
      });
      acIndex++;
    }
  }

  return criteria;
}

export function parseSecurityMatrix(content: string): SecurityMatrixEntry[] {
  const section =
    extractSection(content, 'Security & Access Matrix') ||
    extractSection(content, 'Security Matrix');
  if (!section) return [];

  const entries: SecurityMatrixEntry[] = [];
  const tableRows = section.matchAll(/\|\s*([^|]+)\s*\|\s*([^|]+)\s*\|\s*([^|]+)\s*\|\s*([^|]+)\s*\|/g);
  let isHeader = true;

  for (const row of tableRows) {
    if (isHeader) {
      isHeader = false;
      continue;
    }
    if (row[1].trim().startsWith('-')) continue;
    entries.push({
      persona: row[1].trim(),
      profile: row[1].trim(),
      objectAccess: row[2].trim(),
      fieldAccess: row[3].trim(),
      expectedResult: /\b(deny|denied|no|hidden|block)\b/i.test(row[4]) ? 'DENY' : 'ALLOW',
    });
  }

  return entries;
}

export function parseStoryTestCases(content: string): StoryTestCase[] {
  const cases: StoryTestCase[] = [];
  for (const type of ['positive', 'negative', 'bulk'] as const) {
    const section = extractSection(content, type.charAt(0).toUpperCase() + type.slice(1));
    if (!section) continue;
    for (const b of section.matchAll(/^[-*]\s+(.+)$/gm)) {
      cases.push({ type, description: b[1].trim() });
    }
  }

  if (cases.length === 0) {
    const combined = extractSection(content, 'Test Cases') || extractSection(content, 'Key Scenarios');
    if (combined) {
      for (const b of combined.matchAll(/^[-*]\s+(.+)$/gm)) {
        const desc = b[1].trim();
        const lower = desc.toLowerCase();
        const type: StoryTestCase['type'] =
          /negative|error|denied|invalid|block|hidden/.test(lower)
            ? 'negative'
            : /bulk|251|batch|boundary/.test(lower)
              ? 'bulk'
              : 'positive';
        cases.push({ type, description: desc });
      }
    }
  }

  return cases;
}

export function extractReferencedObjects(content: string): string[] {
  const objects = new Set<string>();
  for (const m of content.matchAll(/(?<![.\w])([A-Z][a-zA-Z0-9_]*(?:__c|__mdt|__e))\b/g)) {
    objects.add(m[1]);
  }
  const standardObjects = [
    'Account', 'Contact', 'Lead', 'Opportunity', 'Case',
    'Campaign', 'Task', 'Event', 'Quote', 'Order',
    'Product2', 'Contract',
  ];
  for (const obj of standardObjects) {
    if (new RegExp(`\\b${obj}\\b`).test(content)) {
      objects.add(obj);
    }
  }
  return [...objects];
}

export function extractReferencedFlows(content: string): string[] {
  const flows = new Set<string>();
  for (const m of content.matchAll(/\b([A-Z][a-zA-Z0-9_]*_(?:Flow|ScreenFlow|Auto)[a-zA-Z0-9_]*)\b/g)) {
    flows.add(m[1]);
  }
  return [...flows];
}

export function extractReferencedLwcs(content: string): string[] {
  const lwcs = new Set<string>();
  for (const m of content.matchAll(/\b(c-[a-z][a-z0-9-]+)\b/g)) {
    lwcs.add(m[1]);
  }
  for (const m of content.matchAll(/\b([a-z][a-zA-Z0-9]*(?:Grid|Table|Form|Modal|Card|Panel|Wizard|Widget))\b/g)) {
    lwcs.add(m[1]);
  }
  return [...lwcs];
}

export function parseStoryMarkdown(rawContent: string): ParsedStory {
  const content = redactSecrets(rawContent);
  const titleMatch = content.match(/^#\s+(.+)$/m);
  return {
    storyId: extractStoryId(content),
    title: titleMatch ? titleMatch[1].trim() : 'Untitled Story',
    description: extractSection(content, 'Description') || extractSection(content, 'TL;DR') || '',
    acceptanceCriteria: parseAcceptanceCriteria(content),
    securityMatrix: parseSecurityMatrix(content),
    testCases: parseStoryTestCases(content),
    objects: extractReferencedObjects(content),
    flows: extractReferencedFlows(content),
    lwcComponents: extractReferencedLwcs(content),
  };
}

export function parseStoryFile(filePath: string): ParsedStory {
  return parseStoryMarkdown(fs.readFileSync(filePath, 'utf8'));
}
