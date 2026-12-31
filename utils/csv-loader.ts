/**
 * RFC-4180 CSV Data Loader for data-driven Playwright test loops.
 * Supports quoted commas, escaped double quotes (""), multiline quoted fields, and CRLF/LF.
 */

import * as fs from 'fs';
import * as path from 'path';

export interface CsvRow {
  [column: string]: string;
}

function splitCsvLines(content: string): string[] {
  const lines: string[] = [];
  let current = '';
  let inQuotes = false;

  for (let i = 0; i < content.length; i++) {
    const ch = content[i];
    if (ch === '"') {
      if (inQuotes && i + 1 < content.length && content[i + 1] === '"') {
        current += '""';
        i++;
      } else {
        inQuotes = !inQuotes;
        current += ch;
      }
    } else if (ch === '\n' && !inQuotes) {
      lines.push(current);
      current = '';
    } else {
      current += ch;
    }
  }
  if (current.trim()) lines.push(current);
  return lines;
}

function parseCsvLine(line: string): string[] {
  const fields: string[] = [];
  let current = '';
  let inQuotes = false;

  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (ch === '"') {
      if (inQuotes && i + 1 < line.length && line[i + 1] === '"') {
        current += '"';
        i++;
      } else {
        inQuotes = !inQuotes;
      }
    } else if (ch === ',' && !inQuotes) {
      fields.push(current);
      current = '';
    } else {
      current += ch;
    }
  }
  fields.push(current);
  return fields;
}

export function parseCsvString(raw: string): CsvRow[] {
  const normalized = raw.replace(/\r\n/g, '\n').replace(/\r/g, '\n');
  const lines = splitCsvLines(normalized);
  if (lines.length < 2) {
    throw new Error('CSV input must contain a header row and at least one data row.');
  }

  const headers = parseCsvLine(lines[0]).map((h) => h.trim()).filter(Boolean);
  if (headers.length === 0) {
    throw new Error('CSV input has no column headers.');
  }

  const rows: CsvRow[] = [];
  for (let i = 1; i < lines.length; i++) {
    const line = lines[i].trim();
    if (!line) continue;
    const values = parseCsvLine(line);
    const row: CsvRow = {};
    for (let j = 0; j < headers.length; j++) {
      row[headers[j]] = (values[j] ?? '').trim();
    }
    rows.push(row);
  }
  return rows;
}

export function parseCsvFile(filePath: string): CsvRow[] {
  const abs = path.isAbsolute(filePath) ? filePath : path.resolve(process.cwd(), filePath);
  if (!fs.existsSync(abs)) {
    throw new Error(`CSV file not found: ${abs}`);
  }
  return parseCsvString(fs.readFileSync(abs, 'utf8'));
}
