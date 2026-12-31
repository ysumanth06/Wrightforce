/**
 * SOQL quoting and Salesforce identifier validation helpers.
 * Every value interpolated into SOQL must pass through one of these functions.
 */

const SF_ID_REGEX = /^[a-zA-Z0-9]{15}(?:[a-zA-Z0-9]{3})?$/;
const SF_API_NAME_REGEX = /^[a-zA-Z][a-zA-Z0-9_]*$/;

/** Escape a string literal for SOQL single-quoted context and wrap in single quotes. */
export function quoteSoqlString(value: string): string {
  const escaped = value
    .replace(/\\/g, '\\\\')
    .replace(/'/g, "\\'")
    .replace(/\n/g, '\\n')
    .replace(/\r/g, '\\r')
    .replace(/\t/g, '\\t');
  return `'${escaped}'`;
}

/** Validate a 15- or 18-character Salesforce ID and return it trimmed. */
export function validateSalesforceId(id: string): string {
  const trimmed = id.trim();
  if (!SF_ID_REGEX.test(trimmed)) {
    throw new Error(`Invalid Salesforce ID for SOQL: "${id}"`);
  }
  return trimmed;
}

/** Validate a Salesforce SObject or Field API name (standard, custom, or namespaced). */
export function validateApiName(name: string): string {
  const trimmed = name.trim();
  if (!SF_API_NAME_REGEX.test(trimmed)) {
    throw new Error(`Invalid Salesforce API name for SOQL: "${name}"`);
  }
  return trimmed;
}

/** Build a validated SOQL IN (...) list literal (without surrounding parentheses). */
export function soqlInList(
  values: readonly string[],
  mode: 'string' | 'id' | 'apiName' = 'string',
): string {
  if (values.length === 0) {
    throw new Error('Cannot build SOQL IN list from an empty array.');
  }
  return values
    .map((v) => {
      if (mode === 'id') return `'${validateSalesforceId(v)}'`;
      if (mode === 'apiName') return `'${validateApiName(v)}'`;
      return quoteSoqlString(v);
    })
    .join(', ');
}
