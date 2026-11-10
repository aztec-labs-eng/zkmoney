// RFC 3986 pchar without ";", and a query of pchar, "/" and "?" without "'", which WHATWG URL
// re-encodes in an http query. Everything else would be rewritten by URL parsing, so it is refused.
// Some servers strip ";" path parameters, reading "..;" as "..".
const SEGMENT = /^(?:[A-Za-z0-9\-._~!$&'()*+,=:@]|%[0-9A-Fa-f]{2})+$/
const PARAMETER = /%3b/i
const QUERY = /^(?:[A-Za-z0-9\-._~!$&()*+,;=:@/?]|%[0-9A-Fa-f]{2})+$/
const ESCAPE = /%([0-9A-Fa-f]{2})/g
const UNRESERVED = /^[A-Za-z0-9\-._~]$/

/**
 * Escapes an upstream may decode into a path change, and escapes of unreserved characters, whose
 * decoded form a route pattern would not see ("%2e%2e" is ".." to WHATWG URL).
 */
function unsafeEscape(text: string): boolean {
  for (const [, hex] of text.matchAll(ESCAPE)) {
    const byte = parseInt(hex!, 16)
    const char = String.fromCharCode(byte)
    if (byte < 0x20 || byte === 0x7f || char === "/" || char === "\\" || char === "%") return true
    if (UNRESERVED.test(char)) return true
  }
  return false
}

/**
 * Whether `path` (with its query) is already in the form URL parsing leaves unchanged, so the route
 * pattern sees exactly what the upstream receives. Refuses dot and empty segments, ";" or "%3B" in
 * the path, an encoded slash, backslash, NUL or percent sign, and any character URL parsing would
 * rewrite.
 */
export function isCanonicalPath(path: string): boolean {
  const q = path.indexOf("?")
  const pathPart = q < 0 ? path : path.slice(0, q)
  if (q >= 0) {
    const query = path.slice(q + 1)
    if (!QUERY.test(query) || unsafeEscape(query)) return false
  }
  if (pathPart === "/") return true
  if (!pathPart.startsWith("/")) return false
  return pathPart
    .slice(1)
    .split("/")
    .every(
      (s) => SEGMENT.test(s) && s !== "." && s !== ".." && !PARAMETER.test(s) && !unsafeEscape(s),
    )
}
