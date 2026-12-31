/**
 * Universal secret redactor and URL sanitizer (HC-2 / HC-10).
 * Scrubs frontdoor URLs, sid tokens, Salesforce session IDs, OAuth tokens,
 * Authorization headers, and PEM private keys before any log, report, or error output.
 */

const SECRET_PATTERNS: ReadonlyArray<{ pattern: RegExp; replacement: string }> = [
  // PEM private keys (multiline)
  {
    pattern: /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z0-9 ]*PRIVATE KEY-----/g,
    replacement: '[REDACTED_PRIVATE_KEY]',
  },
  // Full frontdoor.jsp URLs (with or without protocol)
  {
    pattern: /(?:https?:\/\/[^\s"'<>]+)?\/secur\/frontdoor\.jsp[^\s"'<>]*/gi,
    replacement: '[REDACTED_FRONTDOOR_URL]',
  },
  // Any URL containing sid= or access_token=
  {
    pattern: /https?:\/\/[^\s"'<>]*[?&](?:sid|access_token|refresh_token)=[^\s"'<>]*/gi,
    replacement: '[REDACTED_AUTH_URL]',
  },
  // Bare Salesforce session IDs: 00D + 12-15 alphanumeric chars + '!' + 20+ token chars
  {
    pattern: /\b00D[a-zA-Z0-9]{12,15}![A-Za-z0-9._\-+/=]{20,}\b/g,
    replacement: '[REDACTED_SF_SESSION]',
  },
  // JSON token/secret fields
  {
    pattern: /("(?:accessToken|access_token|refreshToken|refresh_token|sessionId|session_id|sid|authorization|privateKey|private_key)"\s*:\s*)"[^"]*"/gi,
    replacement: '$1"[REDACTED]"',
  },
  // Bearer / OAuth Authorization headers
  {
    pattern: /\b(Authorization\s*:\s*(?:Bearer|OAuth)\s+)[^\s"',;]+/gi,
    replacement: '$1[REDACTED]',
  },
  {
    pattern: /\b(Bearer\s+)[A-Za-z0-9._\-+/=!]{20,}\b/g,
    replacement: '$1[REDACTED]',
  },
  // Query/form secret key=value pairs
  {
    pattern: /\b(sid|access_token|refresh_token|client_secret|authorization)=([^\s&"'<>]+)/gi,
    replacement: '$1=[REDACTED]',
  },
];

/**
 * Redact all Salesforce session/token/credential patterns from text.
 */
export function redactSecrets(input: string): string {
  if (!input) return '';
  let out = input;
  for (const { pattern, replacement } of SECRET_PATTERNS) {
    out = out.replace(pattern, replacement);
  }
  return out;
}

/**
 * Extract and redact a human-readable message from any thrown error value.
 */
export function redactError(err: unknown): string {
  const raw = err instanceof Error ? err.message : String(err ?? '');
  return redactSecrets(raw);
}

/**
 * Detect whether a text blob still contains any known unredacted secret pattern.
 */
export function containsSecretPattern(input: string): boolean {
  if (!input) return false;
  return redactSecrets(input) !== input;
}

/**
 * Return a safe URL stripped of query parameters and fragments (and redacted if frontdoor).
 */
export function safeUrl(rawUrl: string): string {
  if (!rawUrl) return '';
  if (/frontdoor\.jsp/i.test(rawUrl) || /[?&](?:sid|access_token)=/i.test(rawUrl)) {
    return '[REDACTED_AUTH_URL]';
  }
  try {
    const parsed = new URL(rawUrl);
    return `${parsed.origin}${parsed.pathname}`;
  } catch {
    return redactSecrets(rawUrl.split(/[?#]/)[0] || '');
  }
}
