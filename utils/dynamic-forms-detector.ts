import * as fs from 'fs';
import * as path from 'path';

const FINDINGS_PATH = path.resolve(__dirname, '..', 'test-results', 'dynamic-forms-findings.json');

export interface DynamicFormsFinding {
  objectName: string;
  missingFields: string[];
  detectedAt: string;
}

export function resetDynamicFormsFindings(): void {
  if (fs.existsSync(FINDINGS_PATH)) {
    try {
      fs.unlinkSync(FINDINGS_PATH);
    } catch {
      /* ignore */
    }
  }
}

export function readDynamicFormsFindings(): Record<string, DynamicFormsFinding> {
  if (!fs.existsSync(FINDINGS_PATH)) return {};
  try {
    const parsed = JSON.parse(fs.readFileSync(FINDINGS_PATH, 'utf8'));
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    return {};
  }
}

/**
 * Record fields that were expected from describe + classic layout API but absent on live render.
 * Used during pilot runs to auto-detect Lightning Record Pages configured with Dynamic Forms.
 */
export function recordMissingRenderFields(objectName: string, missingFields: readonly string[]): void {
  if (!objectName || missingFields.length === 0) return;
  try {
    const dir = path.dirname(FINDINGS_PATH);
    if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
    const existing = readDynamicFormsFindings();
    const prev = existing[objectName]?.missingFields || [];
    const merged = [...new Set([...prev, ...missingFields])].sort();
    existing[objectName] = {
      objectName,
      missingFields: merged,
      detectedAt: new Date().toISOString(),
    };
    fs.writeFileSync(FINDINGS_PATH, JSON.stringify(existing, null, 2));
  } catch {
    // non-fatal diagnostics write
  }
}

/**
 * Pure helper: format an actionable report of newly detected Dynamic Forms candidate objects.
 */
export function formatDynamicFormsReport(
  findings: Record<string, DynamicFormsFinding>,
  configuredDynamicFormsObjects: readonly string[],
): string | null {
  const configured = new Set(configuredDynamicFormsObjects);
  const newCandidates = Object.values(findings).filter(
    (f) => f.missingFields.length > 0 && !configured.has(f.objectName),
  );
  if (newCandidates.length === 0) return null;

  const lines: string[] = [
    '\n--- Dynamic Forms Pilot Detector ---',
    'Fields present in describe + classic layout API were missing on live render:',
  ];
  for (const c of newCandidates) {
    lines.push(
      `  • ${c.objectName}: ${c.missingFields.length} missing field(s) (${c.missingFields.slice(0, 6).join(', ')}${c.missingFields.length > 6 ? ', ...' : ''})`,
    );
  }
  const mergedList = [...new Set([...configuredDynamicFormsObjects, ...newCandidates.map((c) => c.objectName)])].sort();
  lines.push(
    `  Suggested config/qa.config.json addition: "dynamicFormsObjects": ${JSON.stringify(mergedList)}`,
  );
  lines.push('  (Re-run `npm run qa:generate` after adding to tag tests @dynamic-forms-unverified with soft assertions.)');
  return lines.join('\n');
}
