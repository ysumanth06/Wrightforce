import * as fs from 'fs';
import * as path from 'path';

export type QaRuntimeMode = 'headed' | 'headless';
export type QaEvidenceLevel = 'light' | 'normal' | 'full';
export type QaReportMode = 'failures-only' | 'full-signoff';
export type QaAuthMode = 'direct' | 'login-as';
export type QaBrowserChannel = 'chrome' | 'msedge';
export type QaExtraReporter = string | [string, Record<string, unknown>];

export interface QaConfig {
  defaultMode: QaRuntimeMode;
  browserChannel: QaBrowserChannel;
  runPrecheck: boolean;
  defaultEvidence: QaEvidenceLevel;
  defaultWorkers: number;
  persistTestData: boolean;
  autoCleanupDays: number;
  generateExcelOnFailureOnly: boolean;
  junitReport: boolean;
  extraReporters: QaExtraReporter[];
  screenshotMaskSelectors: string[];
  reportMode: QaReportMode;
  authMode: QaAuthMode;
  readOnly: boolean;
  allowMutations: boolean;
  infraRetryOnly: boolean;
  fullPageScreenshots: boolean;
  genericLabelsOnly: boolean;
  genericPermissionSets: string[];
  approvedRecords: Record<string, string>;
  useMcpForAuthoringOnly: boolean;
  defaultObjects: string[];
  customTabs: string[];
  maxFields: number;
  invalidEmailErrorPattern: string;
  dynamicFormsObjects: string[];
  seedOverrides: Record<string, Record<string, unknown>>;
}

const ROOT_DIR = path.resolve(__dirname, '..');
export const QA_CONFIG_PATH = path.join(ROOT_DIR, 'config', 'qa.config.json');
export const QA_CONFIG_EXAMPLE_PATH = path.join(ROOT_DIR, 'config', 'qa.config.example.json');

const DEFAULT_QA_CONFIG: QaConfig = {
  defaultMode: 'headed',
  browserChannel: 'chrome',
  runPrecheck: true,
  defaultEvidence: 'normal',
  defaultWorkers: 1,
  persistTestData: true,
  autoCleanupDays: 7,
  generateExcelOnFailureOnly: true,
  junitReport: false,
  extraReporters: [],
  screenshotMaskSelectors: [],
  reportMode: 'failures-only',
  authMode: 'direct',
  readOnly: false,
  allowMutations: false,
  infraRetryOnly: true,
  fullPageScreenshots: false,
  genericLabelsOnly: false,
  genericPermissionSets: [],
  approvedRecords: {},
  useMcpForAuthoringOnly: true,
  defaultObjects: ['Account', 'Contact'],
  customTabs: [],
  maxFields: 40,
  invalidEmailErrorPattern: 'valid email address',
  dynamicFormsObjects: [],
  seedOverrides: {},
};

let cachedConfig: QaConfig | null = null;

function splitCsv(value: string | undefined): string[] | undefined {
  if (!value) return undefined;
  const items = value
    .split(',')
    .map((entry) => entry.trim())
    .filter(Boolean);
  return items.length > 0 ? items : undefined;
}

function toBoolean(value: string | undefined, fallback: boolean): boolean {
  if (value === undefined) return fallback;
  const normalized = value.trim().toLowerCase();
  if (['1', 'true', 'yes', 'on'].includes(normalized)) return true;
  if (['0', 'false', 'no', 'off'].includes(normalized)) return false;
  return fallback;
}

function toNumber(value: string | undefined, fallback: number): number {
  if (value === undefined) return fallback;
  const parsed = Number.parseInt(value, 10);
  return Number.isFinite(parsed) ? parsed : fallback;
}

function toMode(value: unknown, fallback: QaRuntimeMode): QaRuntimeMode {
  return value === 'headless' || value === 'headed' ? value : fallback;
}

function toEvidenceLevel(value: unknown, fallback: QaEvidenceLevel): QaEvidenceLevel {
  return value === 'light' || value === 'normal' || value === 'full' ? value : fallback;
}

function readJsonFile(filePath: string): Partial<QaConfig> | null {
  if (!fs.existsSync(filePath)) return null;
  try {
    const raw = fs.readFileSync(filePath, 'utf8');
    return JSON.parse(raw) as Partial<QaConfig>;
  } catch {
    return null;
  }
}

function toReportMode(value: unknown, fallback: QaReportMode): QaReportMode {
  return value === 'failures-only' || value === 'full-signoff' ? value : fallback;
}

function toAuthMode(value: unknown, fallback: QaAuthMode): QaAuthMode {
  return value === 'direct' || value === 'login-as' ? value : fallback;
}

function toBrowserChannel(value: unknown, fallback: QaBrowserChannel): QaBrowserChannel {
  const normalized = typeof value === 'string' ? value.trim().toLowerCase() : '';
  return normalized === 'chrome' || normalized === 'msedge' ? normalized : fallback;
}

function normalizeExtraReporters(value: unknown): QaExtraReporter[] {
  if (!Array.isArray(value)) return [];
  const out: QaExtraReporter[] = [];
  for (const item of value) {
    if (typeof item === 'string' && item.trim()) {
      out.push(item.trim());
    } else if (
      Array.isArray(item) &&
      typeof item[0] === 'string' &&
      item[0].trim() &&
      item[1] &&
      typeof item[1] === 'object' &&
      !Array.isArray(item[1])
    ) {
      out.push([item[0].trim(), item[1] as Record<string, unknown>]);
    }
  }
  return out;
}

function normalizeConfig(raw: Partial<QaConfig> | null | undefined): QaConfig {
  const merged = { ...DEFAULT_QA_CONFIG, ...(raw || {}) };

  return {
    defaultMode: toMode(merged.defaultMode, DEFAULT_QA_CONFIG.defaultMode),
    browserChannel: toBrowserChannel(merged.browserChannel, DEFAULT_QA_CONFIG.browserChannel),
    runPrecheck: Boolean(merged.runPrecheck),
    defaultEvidence: toEvidenceLevel(merged.defaultEvidence, DEFAULT_QA_CONFIG.defaultEvidence),
    defaultWorkers: Number.isFinite(merged.defaultWorkers)
      ? Number(merged.defaultWorkers)
      : DEFAULT_QA_CONFIG.defaultWorkers,
    persistTestData: Boolean(merged.persistTestData),
    autoCleanupDays: Number.isFinite(merged.autoCleanupDays)
      ? Number(merged.autoCleanupDays)
      : DEFAULT_QA_CONFIG.autoCleanupDays,
    generateExcelOnFailureOnly: Boolean(merged.generateExcelOnFailureOnly),
    junitReport: Boolean(merged.junitReport),
    extraReporters: normalizeExtraReporters(merged.extraReporters),
    screenshotMaskSelectors: Array.isArray(merged.screenshotMaskSelectors)
      ? merged.screenshotMaskSelectors.map((v) => String(v).trim()).filter(Boolean)
      : [],
    reportMode: toReportMode(merged.reportMode, DEFAULT_QA_CONFIG.reportMode),
    authMode: toAuthMode(merged.authMode, DEFAULT_QA_CONFIG.authMode),
    readOnly: Boolean(merged.readOnly),
    allowMutations: Boolean(merged.allowMutations),
    infraRetryOnly: merged.infraRetryOnly !== false,
    fullPageScreenshots: Boolean(merged.fullPageScreenshots),
    genericLabelsOnly: Boolean(merged.genericLabelsOnly),
    genericPermissionSets: Array.isArray(merged.genericPermissionSets)
      ? merged.genericPermissionSets.map((v) => String(v).trim()).filter(Boolean)
      : [],
    approvedRecords:
      merged.approvedRecords && typeof merged.approvedRecords === 'object' && !Array.isArray(merged.approvedRecords)
        ? (merged.approvedRecords as Record<string, string>)
        : {},
    useMcpForAuthoringOnly: Boolean(merged.useMcpForAuthoringOnly),
    defaultObjects:
      Array.isArray(merged.defaultObjects) && merged.defaultObjects.length > 0
        ? merged.defaultObjects.map((value) => String(value).trim()).filter(Boolean)
        : [...DEFAULT_QA_CONFIG.defaultObjects],
    customTabs: Array.isArray(merged.customTabs)
      ? merged.customTabs.map((value) => String(value).trim()).filter(Boolean)
      : [...DEFAULT_QA_CONFIG.customTabs],
    maxFields:
      Number.isFinite(merged.maxFields) && Number(merged.maxFields) > 0
        ? Number(merged.maxFields)
        : DEFAULT_QA_CONFIG.maxFields,
    invalidEmailErrorPattern:
      typeof merged.invalidEmailErrorPattern === 'string' && merged.invalidEmailErrorPattern.trim()
        ? merged.invalidEmailErrorPattern.trim()
        : DEFAULT_QA_CONFIG.invalidEmailErrorPattern,
    dynamicFormsObjects: Array.isArray(merged.dynamicFormsObjects)
      ? merged.dynamicFormsObjects.map((value) => String(value).trim()).filter(Boolean)
      : [...DEFAULT_QA_CONFIG.dynamicFormsObjects],
    seedOverrides:
      merged.seedOverrides && typeof merged.seedOverrides === 'object' && !Array.isArray(merged.seedOverrides)
        ? (merged.seedOverrides as Record<string, Record<string, unknown>>)
        : {},
  };
}

function readDiskConfig(): Partial<QaConfig> | null {
  return readJsonFile(QA_CONFIG_PATH) ?? readJsonFile(QA_CONFIG_EXAMPLE_PATH);
}

function applyEnvOverrides(config: QaConfig): QaConfig {
  const headedEnv = process.env.HEADED?.trim().toLowerCase();
  const isCi = process.env.CI?.trim().toLowerCase() === 'true' || process.env.CI === '1';
  const evidenceEnv = process.env.QA_EVIDENCE_LEVEL?.trim().toLowerCase();
  const defaultObjects = splitCsv(process.env.DEFAULT_OBJECTS);
  const authModeEnv = process.env.QA_AUTH_MODE?.trim().toLowerCase();
  const reportModeEnv = process.env.QA_REPORT_MODE?.trim().toLowerCase();
  const browserChannelEnv = process.env.PLAYWRIGHT_BROWSER_CHANNEL?.trim().toLowerCase();

  return {
    defaultMode:
      headedEnv === 'true'
        ? 'headed'
        : headedEnv === 'false' || isCi
          ? 'headless'
          : config.defaultMode,
    browserChannel: toBrowserChannel(browserChannelEnv, config.browserChannel),
    runPrecheck: toBoolean(process.env.QA_RUN_PRECHECK, config.runPrecheck),
    defaultEvidence: toEvidenceLevel(evidenceEnv, config.defaultEvidence),
    defaultWorkers: toNumber(process.env.WORKERS, config.defaultWorkers),
    persistTestData: toBoolean(process.env.QA_PERSIST_TEST_DATA, config.persistTestData),
    autoCleanupDays: toNumber(process.env.QA_AUTO_CLEANUP_DAYS, config.autoCleanupDays),
    generateExcelOnFailureOnly: toBoolean(
      process.env.QA_GENERATE_EXCEL_ON_FAILURE_ONLY,
      config.generateExcelOnFailureOnly,
    ),
    junitReport: toBoolean(process.env.QA_JUNIT_REPORT, config.junitReport),
    extraReporters: config.extraReporters,
    screenshotMaskSelectors:
      splitCsv(process.env.QA_SCREENSHOT_MASK_SELECTORS) ?? config.screenshotMaskSelectors,
    reportMode: toReportMode(reportModeEnv, config.reportMode),
    authMode: toAuthMode(authModeEnv, config.authMode),
    readOnly: toBoolean(process.env.QA_READ_ONLY, config.readOnly),
    allowMutations: toBoolean(process.env.QA_ALLOW_MUTATIONS, config.allowMutations),
    infraRetryOnly: toBoolean(process.env.QA_INFRA_RETRY_ONLY, config.infraRetryOnly),
    fullPageScreenshots: toBoolean(process.env.QA_FULL_PAGE_SCREENSHOTS, config.fullPageScreenshots),
    genericLabelsOnly: toBoolean(process.env.QA_GENERIC_LABELS_ONLY, config.genericLabelsOnly),
    genericPermissionSets: splitCsv(process.env.QA_GENERIC_PERMISSION_SETS) ?? config.genericPermissionSets,
    approvedRecords: config.approvedRecords,
    useMcpForAuthoringOnly: toBoolean(process.env.QA_USE_MCP_FOR_AUTHORING_ONLY, config.useMcpForAuthoringOnly),
    defaultObjects: defaultObjects ?? config.defaultObjects,
    customTabs: splitCsv(process.env.QA_CUSTOM_TABS) ?? config.customTabs,
    maxFields: toNumber(process.env.QA_MAX_FIELDS, config.maxFields),
    invalidEmailErrorPattern:
      process.env.QA_INVALID_EMAIL_ERROR_PATTERN?.trim() || config.invalidEmailErrorPattern,
    dynamicFormsObjects: splitCsv(process.env.QA_DYNAMIC_FORMS_OBJECTS) ?? config.dynamicFormsObjects,
    seedOverrides: config.seedOverrides,
  };
}

export function loadQaConfig(): QaConfig {
  if (cachedConfig) return cachedConfig;
  cachedConfig = applyEnvOverrides(normalizeConfig(readDiskConfig()));
  return cachedConfig;
}

export function resetQaConfigCache(): void {
  cachedConfig = null;
}

export function getQaConfig(): QaConfig {
  return loadQaConfig();
}

export function getQaDefaultObjects(): string[] {
  return [...loadQaConfig().defaultObjects];
}

export function getQaWorkers(): number {
  return loadQaConfig().defaultWorkers;
}

export function isQaHeaded(): boolean {
  return loadQaConfig().defaultMode === 'headed';
}

export function getQaEvidenceLevel(): QaEvidenceLevel {
  return loadQaConfig().defaultEvidence;
}

export function shouldRunPrecheck(): boolean {
  return loadQaConfig().runPrecheck;
}

export function shouldPersistTestData(): boolean {
  return loadQaConfig().persistTestData;
}

export function getQaAutoCleanupDays(): number {
  return loadQaConfig().autoCleanupDays;
}

export function shouldWriteFailureExcelReport(): boolean {
  const env = process.env.QA_EXCEL_REPORT?.trim().toLowerCase();
  if (env === 'false' || env === '0' || env === 'no') return false;
  if (env === 'true' || env === '1' || env === 'yes') return true;
  return loadQaConfig().generateExcelOnFailureOnly;
}

export function shouldEmbedExcelScreenshots(): boolean {
  return getQaEvidenceLevel() === 'full';
}

export function shouldCaptureWorkspaceScreenshots(): boolean {
  return getQaEvidenceLevel() !== 'light';
}

export function shouldUseMcpForAuthoringOnly(): boolean {
  return loadQaConfig().useMcpForAuthoringOnly;
}

export function getQaReportMode(): QaReportMode {
  return loadQaConfig().reportMode;
}

export function getQaAuthMode(): QaAuthMode {
  return loadQaConfig().authMode;
}

export function isQaReadOnly(): boolean {
  return loadQaConfig().readOnly;
}

export function areQaMutationsAllowed(): boolean {
  const cfg = loadQaConfig();
  return cfg.allowMutations && !cfg.readOnly;
}

export function getQaBrowserChannel(): QaBrowserChannel {
  return loadQaConfig().browserChannel;
}

export function shouldWriteJunitReport(): boolean {
  return loadQaConfig().junitReport;
}

export function getQaExtraReporters(): QaExtraReporter[] {
  return [...loadQaConfig().extraReporters];
}

export function getQaScreenshotMaskSelectors(): string[] {
  return [...loadQaConfig().screenshotMaskSelectors];
}

export function getQaConfigSummary(): string {
  const config = loadQaConfig();
  return [
    `mode=${config.defaultMode}`,
    `browser=${config.browserChannel}`,
    `auth=${config.authMode}`,
    `evidence=${config.defaultEvidence}`,
    `workers=${config.authMode === 'login-as' ? 1 : config.defaultWorkers}`,
    `precheck=${config.runPrecheck ? 'on' : 'off'}`,
    `readOnly=${config.readOnly ? 'yes' : 'no'}`,
    `report=${config.reportMode}`,
    `cleanupDays=${config.autoCleanupDays}`,
  ].join(', ');
}
