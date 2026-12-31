/**
 * Direct Lightning Dynamic Forms (`FlexiPage`) Metadata Parser (Gap #2).
 *
 * Parses Salesforce Tooling API `FlexiPage` (`Type = 'RecordPage'`) metadata to extract:
 *   - Whether an object's Lightning Record Page uses Dynamic Forms (`fieldInstance` / `flexipage:fieldSection`)
 *   - Exact unconditional fields (always rendered when FLS permits)
 *   - Conditional fields (gated by `visibilityRule` on the field or its parent `flexipage:fieldSection`)
 *   - UI-level `uiBehavior` overrides (`required` and `readonly`)
 *   - First-section field ordering for priority budgeting
 */

import type { Connection } from 'jsforce';
import { soqlInList, validateApiName } from './soql';
import { redactError } from './redact';

export interface FlexiPageVisibilityRule {
  booleanFilter?: string | null;
  criteria?: Array<{ leftValue?: string; operator?: string; rightValue?: unknown }> | unknown;
}

export interface FlexiPageProperty {
  name?: string;
  value?: string | null;
}

export interface FlexiPageFieldInstance {
  fieldItem?: string;
  fieldInstanceProperties?: FlexiPageProperty[];
  visibilityRule?: FlexiPageVisibilityRule | null;
}

export interface FlexiPageComponentInstance {
  componentName?: string;
  componentInstanceProperties?: FlexiPageProperty[];
  visibilityRule?: FlexiPageVisibilityRule | null;
}

export interface FlexiPageItemInstance {
  fieldInstance?: FlexiPageFieldInstance | null;
  componentInstance?: FlexiPageComponentInstance | null;
}

export interface FlexiPageRegion {
  name?: string;
  type?: string;
  itemInstances?: FlexiPageItemInstance[];
}

export interface FlexiPageMetadataShape {
  type?: string;
  sobjectType?: string;
  flexiPageRegions?: FlexiPageRegion[];
}

export interface DynamicFormsPageInfo {
  objectApiName: string;
  flexiPageName: string;
  isDynamicForms: boolean;
  /** All field API names placed via Dynamic Forms `fieldInstance` (unconditional + conditional) */
  allFieldApiNames: string[];
  /** Fields with NO visibility rule on the field or its enclosing section */
  unconditionalFieldApiNames: string[];
  /** Fields gated by a visibility rule on the field or its enclosing `flexipage:fieldSection` */
  conditionalFieldApiNames: string[];
  /** Fields marked `uiBehavior = required` on the FlexiPage */
  uiRequiredFieldApiNames: string[];
  /** Fields marked `uiBehavior = readonly` on the FlexiPage */
  uiReadOnlyFieldApiNames: string[];
  /** Field API names from the first Dynamic Forms section (for prioritization) */
  firstSectionFieldApiNames: string[];
}

function asArray<T>(val: T | T[] | null | undefined): T[] {
  if (!val) return [];
  return Array.isArray(val) ? val : [val];
}

function hasVisibilityRule(rule: FlexiPageVisibilityRule | null | undefined): boolean {
  if (!rule || typeof rule !== 'object') return false;
  const criteria = asArray(rule.criteria as any);
  if (criteria.length > 0) return true;
  if (typeof rule.booleanFilter === 'string' && rule.booleanFilter.trim().length > 0) return true;
  return false;
}

/**
 * Strip `Record.` prefix from FlexiPage `fieldItem` (e.g. `Record.AccountNumber` -> `AccountNumber`).
 * Returns null for cross-object formulas or non-Record references (e.g. `Record.Owner.Name`).
 */
export function normalizeFlexiPageFieldItem(fieldItem: string | undefined): string | null {
  const raw = (fieldItem || '').trim();
  if (!raw) return null;
  const stripped = raw.startsWith('Record.') ? raw.slice('Record.'.length) : raw;
  // Ignore multi-hop relationship paths (e.g. Owner.Email) — only direct sObject fields
  if (!stripped || stripped.includes('.')) return null;
  return stripped;
}

/**
 * Pure parser: extract Dynamic Forms fields, visibility-rule splits, and UI behavior overrides
 * from a Tooling API `FlexiPage.Metadata` object.
 */
export function parseFlexiPageMetadata(
  objectApiName: string,
  flexiPageName: string,
  metadata: FlexiPageMetadataShape | null | undefined,
): DynamicFormsPageInfo {
  const regions = asArray(metadata?.flexiPageRegions);
  const regionByName = new Map<string, FlexiPageRegion>();
  for (const r of regions) {
    if (r?.name) regionByName.set(r.name, r);
  }

  // Pass 1: identify conditional facet regions referenced by conditional `flexipage:fieldSection` components
  // and locate the first fieldSection's column facets for first-section prioritization.
  let hasFieldSection = false;
  const conditionalFacetRegions = new Set<string>();
  const firstSectionFacetRegions = new Set<string>();
  let capturedFirstSection = false;

  const collectChildFacetNames = (facetRegionName: string, into: Set<string>, depth = 0): void => {
    if (!facetRegionName || depth > 4 || into.has(facetRegionName)) return;
    into.add(facetRegionName);
    const reg = regionByName.get(facetRegionName);
    if (!reg) return;
    for (const item of asArray(reg.itemInstances)) {
      const comp = item?.componentInstance;
      if (!comp) continue;
      for (const prop of asArray(comp.componentInstanceProperties)) {
        if ((prop?.name === 'body' || prop?.name === 'columns') && prop?.value) {
          collectChildFacetNames(prop.value, into, depth + 1);
        }
      }
    }
  };

  for (const region of regions) {
    for (const item of asArray(region?.itemInstances)) {
      const comp = item?.componentInstance;
      if (!comp || comp.componentName !== 'flexipage:fieldSection') continue;
      hasFieldSection = true;
      const sectionIsConditional = hasVisibilityRule(comp.visibilityRule);
      const columnsProp = asArray(comp.componentInstanceProperties).find((p) => p?.name === 'columns');
      if (columnsProp?.value) {
        if (sectionIsConditional) {
          collectChildFacetNames(columnsProp.value, conditionalFacetRegions);
        }
        if (!capturedFirstSection) {
          collectChildFacetNames(columnsProp.value, firstSectionFacetRegions);
          capturedFirstSection = true;
        }
      }
    }
  }

  // Pass 2: collect all `fieldInstance` entries across all regions
  const allFields = new Set<string>();
  const unconditionalFields = new Set<string>();
  const conditionalFields = new Set<string>();
  const uiRequiredFields = new Set<string>();
  const uiReadOnlyFields = new Set<string>();
  const firstSectionFields = new Set<string>();

  for (const region of regions) {
    const regionName = region?.name || '';
    const regionIsConditional = conditionalFacetRegions.has(regionName);
    const regionIsFirstSection = firstSectionFacetRegions.has(regionName);

    for (const item of asArray(region?.itemInstances)) {
      const fi = item?.fieldInstance;
      if (!fi?.fieldItem) continue;

      const apiName = normalizeFlexiPageFieldItem(fi.fieldItem);
      if (!apiName) continue;

      allFields.add(apiName);
      const isCond = regionIsConditional || hasVisibilityRule(fi.visibilityRule);
      if (isCond) {
        conditionalFields.add(apiName);
      } else {
        unconditionalFields.add(apiName);
      }

      if (regionIsFirstSection) {
        firstSectionFields.add(apiName);
      }

      for (const prop of asArray(fi.fieldInstanceProperties)) {
        if (prop?.name === 'uiBehavior') {
          const val = (prop.value || '').trim().toLowerCase();
          if (val === 'required') uiRequiredFields.add(apiName);
          else if (val === 'readonly') uiReadOnlyFields.add(apiName);
        }
      }
    }
  }

  // If a field appears both unconditionally in one place and conditionally in another, keep it unconditional
  for (const u of unconditionalFields) {
    conditionalFields.delete(u);
  }

  const isDynamicForms = allFields.size > 0 || hasFieldSection;
  const firstSectionList =
    firstSectionFields.size > 0 ? [...firstSectionFields] : [...unconditionalFields].slice(0, 12);

  return {
    objectApiName,
    flexiPageName,
    isDynamicForms,
    allFieldApiNames: [...allFields],
    unconditionalFieldApiNames: [...unconditionalFields],
    conditionalFieldApiNames: [...conditionalFields],
    uiRequiredFieldApiNames: [...uiRequiredFields],
    uiReadOnlyFieldApiNames: [...uiReadOnlyFields],
    firstSectionFieldApiNames: firstSectionList,
  };
}

/**
 * Live Tooling API scanner: discovers RecordPage FlexiPages for the target objects and parses
 * Dynamic Forms metadata per page (1-by-1 `retrieve` to respect Tooling API Metadata query rules).
 * Gracefully degrades to `{}` if Tooling API access is unavailable.
 */
export async function fetchDynamicFormsForObjects(
  adminConn: Pick<Connection, 'tooling'>,
  objectApiNames: readonly string[],
): Promise<Record<string, DynamicFormsPageInfo>> {
  const results: Record<string, DynamicFormsPageInfo> = {};
  if (!adminConn?.tooling || objectApiNames.length === 0) return results;

  try {
    const validObjects = objectApiNames.map((o) => validateApiName(o));
    const inClause = soqlInList(validObjects, 'string');
    const listRes = await adminConn.tooling.query<{
      Id: string;
      DeveloperName: string;
      EntityDefinition?: { QualifiedApiName?: string } | null;
    }>(
      `SELECT Id, DeveloperName, EntityDefinition.QualifiedApiName FROM FlexiPage WHERE Type = 'RecordPage' AND EntityDefinition.QualifiedApiName IN (${inClause})`,
    );

    const records = listRes.records || [];
    for (const rec of records) {
      const objName = rec.EntityDefinition?.QualifiedApiName;
      if (!objName || !rec.Id) continue;
      try {
        const full = (await adminConn.tooling.sobject('FlexiPage').retrieve(rec.Id)) as {
          DeveloperName?: string;
          Metadata?: FlexiPageMetadataShape;
        };
        const parsed = parseFlexiPageMetadata(objName, full.DeveloperName || rec.DeveloperName, full.Metadata);
        if (!parsed.isDynamicForms) continue;

        // If multiple Dynamic Forms RecordPages exist for an object, prefer the one with more fields
        const prev = results[objName];
        if (!prev || parsed.allFieldApiNames.length > prev.allFieldApiNames.length) {
          results[objName] = parsed;
        }
      } catch {
        // Skip unreadable FlexiPage without failing the whole scan
      }
    }
  } catch (err) {
    console.warn(`[flexipage-parser] Tooling API FlexiPage scan skipped: ${redactError(err)}`);
  }

  return results;
}
