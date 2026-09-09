/** Header and body canonicalisation (RFC 6376 3.4). */

export type Canonicalization = "simple" | "relaxed"

export interface CanonicalizationPair {
  readonly header: Canonicalization
  readonly body: Canonicalization
}

function isCanonicalization(value: string): value is Canonicalization {
  return value === "simple" || value === "relaxed"
}

/** c= defaults to simple/simple, and a lone value names the header algorithm only. */
export function parseCanonicalization(tag: string | null): CanonicalizationPair | null {
  if (tag === null || tag === "") return { header: "simple", body: "simple" }
  const parts = tag
    .replace(/[ \t\r\n]/g, "")
    .toLowerCase()
    .split("/")
  if (parts.length > 2) return null
  const header = parts[0] ?? ""
  const body = parts[1] ?? "simple"
  if (!isCanonicalization(header) || !isCanonicalization(body)) return null
  return { header, body }
}

/**
 * Takes a field as it appears on the wire (name, colon, folded value, no terminating CRLF) and
 * returns the octets to hash. The caller appends the CRLF, except for the DKIM-Signature field
 * itself which is hashed without one.
 */
export function canonicalizeHeaderField(raw: string, canonicalization: Canonicalization): string {
  if (canonicalization === "simple") return raw

  const colon = raw.indexOf(":")
  if (colon === -1) return raw.trim().toLowerCase()
  const name = raw.slice(0, colon).trim().toLowerCase()
  const value = raw
    .slice(colon + 1)
    .replace(/\r\n(?=[ \t])/g, "") // unfold; the folding whitespace stays and collapses below
    .replace(/[ \t]+/g, " ")
    .replace(/^ | $/g, "")
  return `${name}:${value}`
}

/**
 * DKIM is defined over CRLF text but a mail store hands back whatever it happens to hold, so line
 * endings are normalised first. A store that mangled the body beyond this produces a body hash
 * failure, never a wrongful pass.
 */
export function normaliseEol(text: string): string {
  return text.replace(/\r\n|\r|\n/g, "\r\n")
}

/** Body octets in, canonical body octets out. Both algorithms drop trailing empty lines. */
export function canonicalizeBody(raw: string, canonicalization: Canonicalization): string {
  const body = normaliseEol(raw)
  if (canonicalization === "simple") {
    const trimmed = body.replace(/(\r\n)*$/, "")
    return trimmed === "" ? "\r\n" : trimmed + "\r\n"
  }

  const collapsed = body
    .split("\r\n")
    .map((line) => line.replace(/[ \t]+/g, " ").replace(/ $/, ""))
    .join("\r\n")
    .replace(/(\r\n)*$/, "")
  // An empty relaxed body hashes as the null input, where simple hashes a bare CRLF.
  return collapsed === "" ? "" : collapsed + "\r\n"
}
