import { inspect } from 'node:util';

/**
 * A thrown plain object (an RPC error, for example) stringifies to "[object Object]". This keeps its
 * content, hides credential-like values and caps the length so it is safe to log and store.
 */
export function describeThrown(value: unknown): string {
  return inspect(value, {
    depth: 4,
    breakLength: Infinity,
    maxStringLength: 500,
  })
    .replace(
      /((?:authorization|api[-_]?key|token|secret|password|cookie)['"]?\s*[:=]\s*)('[^']*'|"[^"]*"|Bearer \S+|[^,}\s]+)/gi,
      '$1[redacted]',
    )
    .slice(0, 2000);
}
