const SENSITIVE_KEY_PATTERN = /(?:api[_-]?key|access[_-]?token|refresh[_-]?token|token|secret|password|credential|authorization)/i;

/**
 * Redacts external text before it crosses a persistence or UI boundary.
 * This intentionally operates on text rather than trying to understand a
 * provider's payload schema. It is a last boundary, not a secret store.
 */
export function redactExternalText(value: unknown): string {
  const text = value instanceof Error ? value.message : String(value ?? '');
  return text
    .replace(/(authorization\s*:\s*bearer\s+)[^\s,;]+/gi, '$1[REDACTED]')
    .replace(/(\bbearer\s+)[^\s,;]+/gi, '$1[REDACTED]')
    .replace(/(https?:\/\/)([^/\s:@]+):([^@\s/]+)@/gi, '$1[REDACTED]@')
    .replace(/([?&](?:api[_-]?key|access[_-]?token|refresh[_-]?token|token|secret|password|key)=)[^&#\s]+/gi, '$1[REDACTED]')
    .replace(
      /(\b(?:api[_-]?key|access[_-]?token|refresh[_-]?token|token|secret|password|credential|authorization)\b\s*[:=]\s*)(["']?)([^"',;\s}\]]+)\2/gi,
      '$1$2[REDACTED]$2',
    );
}

/** Redacts sensitive object fields while preserving safe diagnostic shape. */
export function redactExternalValue(value: unknown): unknown {
  if (typeof value === 'string') return redactExternalText(value);
  if (Array.isArray(value)) return value.map((item) => redactExternalValue(item));
  if (!value || typeof value !== 'object') return value;

  const result: Record<string, unknown> = {};
  for (const [key, item] of Object.entries(value)) {
    result[key] = SENSITIVE_KEY_PATTERN.test(key) ? '[REDACTED]' : redactExternalValue(item);
  }
  return result;
}

export function redactExternalError(error: unknown): string {
  return redactExternalText(error instanceof Error ? error.message : error);
}
