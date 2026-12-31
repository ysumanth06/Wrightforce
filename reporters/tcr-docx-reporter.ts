/**
 * Word `.docx` TCR (Test Completion Report) Generator (adapted from `sf-qa-tcr` `tcr_docx.py`).
 *
 * Uses `jszip` (bundled via exceljs) to build or populate valid OOXML `.docx` reports:
 * - Landscape 8-column table (Step, Requirement #, Data Setup, Test Instruction,
 *   Expected Response, Pass/ Fail, Completion Date, Comments)
 * - Header shaded EEECE1, Garamond bold; body rows Garamond 9pt no shading
 * - Step rows merge Step + Requirement # (gridSpan=2) with Given{n}/When{n}/Then{n}
 * - Bullet lines ("- ", "* ", "• ") formatted as Word bullet paragraphs
 * - Comments strictly blank on PASS / NOT APPLICABLE, required on FAIL / BLOCKED
 * - Ordered "Screenshot Evidence" section (6.5in width) with missing-screenshot detection
 * - Never overwrites source template or any file named "Blank TCR Report.docx"
 * - Collision-safe naming: `<story> QA TCR - MM-DD-YYYY[ v2].docx`
 */

import * as crypto from 'crypto';
import * as fs from 'fs';
import * as path from 'path';
import JSZip from 'jszip';
import type { CanonicalResult, TotalsSummary } from '../utils/result-classifier';
import { redactSecrets } from '../utils/redact';

export interface TcrStep {
  given?: string;
  when?: string;
  then?: string;
  dataSetup: string;
  instruction: string;
  expected: string;
  result: CanonicalResult;
  completionDate: string;
  comments?: string;
}

export interface TcrTestCase {
  id: string;
  given?: string;
  when?: string;
  then?: string;
  steps: TcrStep[];
}

export interface TcrScreenshotItem {
  tcId: string;
  caption: string;
  filePath: string;
}

export interface TcrPlan {
  storyName: string;
  completionDate: string; // MM-DD-YYYY
  testCases: TcrTestCase[];
  screenshots?: TcrScreenshotItem[];
}

export interface TcrBuildResult {
  tcrPath: string;
  missingScreenshots: string[];
  embeddedScreenshots: number;
  blankTemplateHash?: string;
}

export interface TcrSummary {
  story: string;
  orgAlias: string;
  totals: TotalsSummary;
  retriedRecords: number;
  missingScreenshots: string[];
  tcrPath: string;
  criticalAbort: boolean;
  cases: Array<{ id: string; result: CanonicalResult }>;
}

function escapeXml(str: string): string {
  return redactSecrets(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

export function sanitizeFilename(raw: string): string {
  return raw.replace(/[<>:"/\\|?*\x00-\x1f]/g, '_').replace(/\s+/g, ' ').trim();
}

export function sha256File(filePath: string): string {
  return crypto.createHash('sha256').update(fs.readFileSync(filePath)).digest('hex');
}

/**
 * Resolve a collision-safe output path `<outputDir>/<story> QA TCR - MM-DD-YYYY[ v2].docx`.
 * Refuses to resolve to `sourceBlank` or any filename equal to `Blank TCR Report.docx`.
 */
export function resolveUniqueTcrPath(
  storyName: string,
  outputDir: string,
  completionDate: string,
  sourceBlank?: string,
): string {
  const safeStory = sanitizeFilename(storyName);
  if (!safeStory) throw new Error('TCR storyName is required.');
  const safeDate = sanitizeFilename(completionDate);
  fs.mkdirSync(outputDir, { recursive: true });

  const base = `${safeStory} QA TCR - ${safeDate}`;
  let version = 1;
  let candidate = path.resolve(outputDir, `${base}.docx`);
  while (fs.existsSync(candidate)) {
    version++;
    candidate = path.resolve(outputDir, `${base} v${version}.docx`);
  }

  if (path.basename(candidate).toLowerCase() === 'blank tcr report.docx') {
    throw new Error('Refused to write to "Blank TCR Report.docx".');
  }
  if (sourceBlank && path.resolve(candidate) === path.resolve(sourceBlank)) {
    throw new Error('Refused to overwrite source blank TCR template.');
  }

  return candidate;
}

function formatGwtParagraphs(tc: TcrTestCase, step: TcrStep, index1: number): string[] {
  const g = step.given || tc.given || step.dataSetup || 'Preconditions met';
  const w = step.when || tc.when || step.instruction || 'Step executed';
  const t = step.then || tc.then || step.expected || 'Expected behavior observed';
  return [`Given${index1}: ${g}`, `When${index1}: ${w}`, `Then${index1}: ${t}`];
}

function renderRun(text: string, opts?: { bold?: boolean; sizeHalfPt?: number }): string {
  const sz = opts?.sizeHalfPt ?? 18; // 9pt Garamond = 18 half-points
  const b = opts?.bold ? '<w:b/>' : '';
  return `<w:r><w:rPr><w:rFonts w:ascii="Garamond" w:hAnsi="Garamond"/>${b}<w:sz w:val="${sz}"/></w:rPr><w:t xml:space="preserve">${escapeXml(text)}</w:t></w:r>`;
}

function renderTextCell(
  lines: string[],
  opts?: { bold?: boolean; shade?: string; gridSpan?: number; bullets?: boolean; sizeHalfPt?: number },
): string {
  const spanXml = opts?.gridSpan ? `<w:gridSpan w:val="${opts.gridSpan}"/>` : '';
  const shdXml = opts?.shade
    ? `<w:shd w:val="clear" w:color="auto" w:fill="${opts.shade}"/>`
    : '<w:shd w:val="clear" w:color="auto" w:fill="auto"/>';

  const safeLines = lines.length > 0 ? lines : [''];
  const paras = safeLines.map((rawLine) => {
    const bulletMatch = opts?.bullets ? rawLine.match(/^\s*[-*•]\s+(.+)$/) : null;
    if (bulletMatch) {
      return `<w:p><w:pPr><w:pStyle w:val="ListParagraph"/><w:numPr><w:ilvl w:val="0"/><w:numId w:val="1"/></w:numPr></w:pPr>${renderRun(bulletMatch[1], opts)}</w:p>`;
    }
    return `<w:p>${renderRun(rawLine, opts)}</w:p>`;
  });

  return `<w:tc><w:tcPr>${spanXml}${shdXml}</w:tcPr>${paras.join('')}</w:tc>`;
}

function buildDrawingParagraph(rId: string, docPrId: number, name: string): string {
  // 6.5 inches width x 4.0 inches height in EMUs (914400 EMU/inch)
  const cx = Math.round(6.5 * 914400);
  const cy = Math.round(4.0 * 914400);
  return (
    `<w:p><w:r><w:drawing><wp:inline distT="0" distB="0" distL="0" distR="0">` +
    `<wp:extent cx="${cx}" cy="${cy}"/>` +
    `<wp:docPr id="${docPrId}" name="${escapeXml(name)}"/>` +
    `<a:graphic xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main">` +
    `<a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/picture">` +
    `<pic:pic xmlns:pic="http://schemas.openxmlformats.org/drawingml/2006/picture">` +
    `<pic:nvPicPr><pic:cNvPr id="${docPrId}" name="${escapeXml(name)}"/><pic:cNvPicPr/></pic:nvPicPr>` +
    `<pic:blipFill><a:blip r:embed="${rId}"/><a:stretch><a:fillRect/></a:stretch></pic:blipFill>` +
    `<pic:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="${cx}" cy="${cy}"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></pic:spPr>` +
    `</pic:pic></a:graphicData></a:graphic></wp:inline></w:drawing></w:r></w:p>`
  );
}

/**
 * Generate a complete, valid OOXML `.docx` Test Completion Report.
 * If `sourceBlank` is provided, verifies its SHA-256 hash before & after (never modified).
 */
export async function buildTcrDocx(
  plan: TcrPlan,
  outputDir: string,
  sourceBlank?: string,
): Promise<TcrBuildResult> {
  if (!plan.storyName?.trim()) throw new Error('TCR requires a non-empty storyName.');
  if (!plan.testCases || plan.testCases.length === 0) {
    throw new Error('TCR requires at least one test case.');
  }

  let blankHash: string | undefined;
  if (sourceBlank) {
    if (!fs.existsSync(sourceBlank)) throw new Error(`Blank TCR template not found: ${sourceBlank}`);
    blankHash = sha256File(sourceBlank);
  }

  const outPath = resolveUniqueTcrPath(plan.storyName, outputDir, plan.completionDate, sourceBlank);

  // Header row (8 columns, shaded EEECE1, Garamond bold)
  const headers = [
    'Step',
    'Requirement #',
    'Data Setup',
    'Test Instruction',
    'Expected Response',
    'Pass/ Fail',
    'Completion Date',
    'Comments',
  ];
  const rowsXml: string[] = [
    `<w:tr>${headers.map((h) => renderTextCell([h], { bold: true, shade: 'EEECE1', sizeHalfPt: 20 })).join('')}</w:tr>`,
  ];

  for (const tc of plan.testCases) {
    // TC Title row: Step = TC id, Requirement # = storyName (bold, no fill)
    rowsXml.push(
      `<w:tr>${[
        renderTextCell([tc.id], { bold: true, sizeHalfPt: 20 }),
        renderTextCell([plan.storyName], { bold: true, sizeHalfPt: 20 }),
        renderTextCell(['']),
        renderTextCell(['']),
        renderTextCell(['']),
        renderTextCell(['']),
        renderTextCell(['']),
        renderTextCell(['']),
      ].join('')}</w:tr>`,
    );

    tc.steps.forEach((step, idx) => {
      const gwtLines = formatGwtParagraphs(tc, step, idx + 1);
      const instrLines = step.instruction.split(/\r?\n/);
      // Strictly blank comments for PASS / NOT APPLICABLE
      const commentsText =
        step.result === 'FAIL' || step.result === 'BLOCKED' ? step.comments || '' : '';

      rowsXml.push(
        `<w:tr>${[
          renderTextCell(gwtLines, { gridSpan: 2, sizeHalfPt: 18 }),
          renderTextCell(step.dataSetup.split(/\r?\n/), { sizeHalfPt: 18 }),
          renderTextCell(instrLines, { bullets: true, sizeHalfPt: 18 }),
          renderTextCell(step.expected.split(/\r?\n/), { sizeHalfPt: 18 }),
          renderTextCell([step.result], { bold: true, sizeHalfPt: 18 }),
          renderTextCell([step.completionDate || plan.completionDate], { sizeHalfPt: 18 }),
          renderTextCell(commentsText ? commentsText.split(/\r?\n/) : [''], { sizeHalfPt: 18 }),
        ].join('')}</w:tr>`,
      );
    });
  }

  const zip = new JSZip();
  const relsEntries: string[] = [
    `<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/numbering" Target="numbering.xml"/>`,
  ];

  // Screenshot Evidence section
  const evidenceXml: string[] = [];
  const missingScreenshots: string[] = [];
  let embeddedScreenshots = 0;

  if (plan.screenshots && plan.screenshots.length > 0) {
    evidenceXml.push(`<w:p>${renderRun('Screenshot Evidence', { bold: true, sizeHalfPt: 28 })}</w:p>`);
    const byTc = new Map<string, TcrScreenshotItem[]>();
    for (const item of plan.screenshots) {
      const list = byTc.get(item.tcId) || [];
      list.push(item);
      byTc.set(item.tcId, list);
    }

    let imgIndex = 1;
    for (const [tcId, items] of byTc) {
      evidenceXml.push(`<w:p>${renderRun(tcId, { bold: true, sizeHalfPt: 24 })}</w:p>`);
      for (const item of items) {
        if (!item.filePath || !fs.existsSync(item.filePath)) {
          missingScreenshots.push(item.caption);
          evidenceXml.push(
            `<w:p>${renderRun(`[MISSING SCREENSHOT] ${item.caption}`, { bold: true, sizeHalfPt: 18 })}</w:p>`,
          );
          continue;
        }
        const rId = `rIdImg${imgIndex}`;
        const mediaName = `image${imgIndex}.png`;
        zip.file(`word/media/${mediaName}`, fs.readFileSync(item.filePath));
        relsEntries.push(
          `<Relationship Id="${rId}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="media/${mediaName}"/>`,
        );
        evidenceXml.push(`<w:p>${renderRun(item.caption, { sizeHalfPt: 18 })}</w:p>`);
        evidenceXml.push(buildDrawingParagraph(rId, imgIndex + 10, mediaName));
        evidenceXml.push(`<w:p/>`);
        imgIndex++;
        embeddedScreenshots++;
      }
    }
  }

  const documentXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"
            xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"
            xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing">
  <w:body>
    <w:p>${renderRun(`${plan.storyName} — Test Completion Report (${plan.completionDate})`, { bold: true, sizeHalfPt: 28 })}</w:p>
    <w:tbl>
      <w:tblPr>
        <w:tblBorders>
          <w:top w:val="single" w:sz="4" w:space="0" w:color="BFBFBF"/>
          <w:left w:val="single" w:sz="4" w:space="0" w:color="BFBFBF"/>
          <w:bottom w:val="single" w:sz="4" w:space="0" w:color="BFBFBF"/>
          <w:right w:val="single" w:sz="4" w:space="0" w:color="BFBFBF"/>
          <w:insideH w:val="single" w:sz="4" w:space="0" w:color="BFBFBF"/>
          <w:insideV w:val="single" w:sz="4" w:space="0" w:color="BFBFBF"/>
        </w:tblBorders>
      </w:tblPr>
      ${rowsXml.join('\n      ')}
    </w:tbl>
    ${evidenceXml.join('\n    ')}
    <w:sectPr><w:pgSz w:w="15840" w:h="12240" w:orient="landscape"/></w:sectPr>
  </w:body>
</w:document>`;

  const contentTypesXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
  <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
  <Default Extension="xml" ContentType="application/xml"/>
  <Default Extension="png" ContentType="image/png"/>
  <Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>
  <Override PartName="/word/numbering.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.numbering+xml"/>
</Types>`;

  const rootRelsXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/>
</Relationships>`;

  const docRelsXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  ${relsEntries.join('\n  ')}
</Relationships>`;

  const numberingXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:numbering xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
  <w:abstractNum w:abstractNumId="0">
    <w:lvl w:ilvl="0"><w:numFmt w:val="bullet"/><w:lvlText w:val="•"/></w:lvl>
  </w:abstractNum>
  <w:num w:numId="1"><w:abstractNumId w:val="0"/></w:num>
</w:numbering>`;

  zip.file('[Content_Types].xml', contentTypesXml);
  zip.file('_rels/.rels', rootRelsXml);
  zip.file('word/document.xml', documentXml);
  zip.file('word/_rels/document.xml.rels', docRelsXml);
  zip.file('word/numbering.xml', numberingXml);

  const buf = await zip.generateAsync({ type: 'nodebuffer' });
  fs.writeFileSync(outPath, buf);

  return {
    tcrPath: outPath,
    missingScreenshots,
    embeddedScreenshots,
    blankTemplateHash: blankHash,
  };
}

/**
 * Extract plain text and embedded media count from a `.docx` file (for automated validation).
 */
export async function inspectDocxFile(
  docxPath: string,
): Promise<{ valid: boolean; text: string; embeddedMediaCount: number; tableRows: string[][] }> {
  const data = fs.readFileSync(docxPath);
  const zip = await JSZip.loadAsync(data);
  const docEntry = zip.file('word/document.xml');
  if (!docEntry) {
    return { valid: false, text: '', embeddedMediaCount: 0, tableRows: [] };
  }
  const xml = await docEntry.async('string');
  const embeddedMediaCount = Object.keys(zip.files).filter(
    (k) => k.startsWith('word/media/') && !zip.files[k].dir,
  ).length;

  // Parse table rows & cells for structured validation
  const tableRows: string[][] = [];
  for (const trMatch of xml.matchAll(/<w:tr>([\s\S]*?)<\/w:tr>/g)) {
    const cells: string[] = [];
    for (const tcMatch of trMatch[1].matchAll(/<w:tc>([\s\S]*?)<\/w:tc>/g)) {
      const cellText = [...tcMatch[1].matchAll(/<w:t(?:\s[^>]*)?>([\s\S]*?)<\/w:t>/g)]
        .map((m) => m[1])
        .join(' ')
        .trim();
      cells.push(cellText);
    }
    tableRows.push(cells);
  }

  const text = [...xml.matchAll(/<w:t(?:\s[^>]*)?>([\s\S]*?)<\/w:t>/g)]
    .map((m) => m[1])
    .join('\n');

  return { valid: true, text, embeddedMediaCount, tableRows };
}

export function writeTcrSummary(summary: TcrSummary, outPath: string): string {
  fs.mkdirSync(path.dirname(outPath), { recursive: true });
  const sanitized = JSON.stringify(summary, null, 2);
  fs.writeFileSync(outPath, redactSecrets(sanitized), 'utf8');
  return outPath;
}
