/**
 * A request path in the one form the office rules are written in. Express also
 * accepts "/orders/x/STATUS", "//orders/x/status" and "/orders/x/status/": the
 * permission map (A8) and the audit log must see the same route it runs.
 */
export const plainRoutePath = (path: string): string =>
  path.split('?')[0].toLowerCase().replace(/\/{2,}/g, '/').replace(/(.)\/+$/, '$1');

/**
 * The record id in a path segment or a request, in the one form ids are stored
 * in. Postgres also reads a uuid in capitals, percent-encoded, without hyphens
 * or in braces, so such a request changes the record.
 */
export const recordId = (raw: unknown): string | undefined => {
  let s = String(raw ?? '');
  try {
    s = decodeURIComponent(s);
  } catch {
    /* not encoded text */
  }
  s = s.trim().toLowerCase();
  if (/^\d+$/.test(s)) return s;
  const hex = s.replace(/^\{|\}$/g, '').replace(/-/g, '');
  if (!/^[0-9a-f]{32}$/.test(hex)) return undefined;
  return hex.replace(/^(.{8})(.{4})(.{4})(.{4})(.{12})$/, '$1-$2-$3-$4-$5');
};
