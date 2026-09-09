/** DKIM-Signature tag-list parsing (RFC 6376 3.2, 3.5). */

import { parseCanonicalization, type Canonicalization } from "./canonicalize"

import type { DkimSignatureTags } from "./types"

export type TagListResult =
  | { readonly ok: true; readonly tags: Map<string, string> }
  | { readonly ok: false; readonly reason: string }

const TAG_NAME = /^[A-Za-z][A-Za-z0-9_]*$/

/** Tag values keep their internal folding whitespace; callers strip it where the grammar allows. */
export function parseTagList(input: string): TagListResult {
  const tags = new Map<string, string>()
  for (const chunk of input.split(";")) {
    if (chunk.trim() === "") continue
    const eq = chunk.indexOf("=")
    if (eq === -1) return { ok: false, reason: `tag "${chunk.trim()}" has no value` }
    const name = chunk.slice(0, eq).trim()
    if (!TAG_NAME.test(name)) return { ok: false, reason: `invalid tag name "${name}"` }
    if (tags.has(name)) return { ok: false, reason: `duplicate tag "${name}"` }
    tags.set(name, chunk.slice(eq + 1).trim())
  }
  return { ok: true, tags }
}

export type SignatureParseResult =
  | { readonly ok: true; readonly tags: DkimSignatureTags }
  | { readonly ok: false; readonly reason: string }

export function parseDkimSignature(headerValue: string): SignatureParseResult {
  const parsed = parseTagList(headerValue)
  if (!parsed.ok) return parsed
  const get = (name: string): string | null => parsed.tags.get(name) ?? null
  return {
    ok: true,
    tags: {
      version: get("v"),
      algorithm: get("a"),
      canonicalization: get("c"),
      domain: get("d"),
      selector: get("s"),
      signedHeaders: get("h"),
      bodyHash: get("bh"),
      signature: get("b"),
      bodyLength: get("l"),
      expiry: get("x"),
      timestamp: get("t"),
      identity: get("i"),
      queryMethods: get("q"),
      all: parsed.tags,
    },
  }
}

/**
 * Empties the b= value in place, which is what the signer hashed. Everything else, including the
 * whitespace around the tag and folding elsewhere in the field, must survive byte for byte for
 * simple canonicalisation. Base64 cannot contain ";", so the value runs to the next tag or the end.
 */
export function stripSignatureValue(rawHeader: string): string {
  return rawHeader.replace(/([;:][ \t\r\n]*b[ \t\r\n]*=)[^;]*/, "$1")
}

/** h= is a colon-separated list; entries may carry folding whitespace and any case. */
export function parseSignedHeaderList(value: string): string[] {
  return value
    .split(":")
    .map((name) => name.replace(/[ \t\r\n]/g, "").toLowerCase())
    .filter((name) => name !== "")
}

/**
 * The tags a caller reading a header block reaches for, whitespace already stripped.
 *
 * A compact view over the same parse, never a second one. Values keep their RFC 6376 3.2 folding
 * whitespace until here; reading `l = 500` as no `l=` would silently un-do the rejection that stops
 * content being appended after signing.
 */
export interface Signature {
  raw: string
  d: string
  s: string
  bh: string
  b: string
  h: string[]
  headerCanon: Canonicalization
  bodyCanon: Canonicalization
  l: string | null
  x: number | null
  alg: string
}

const compact = (tags: Map<string, string> | null, name: string): string =>
  (tags?.get(name) ?? "").replace(/\s+/g, "")

/**
 * Every DKIM-Signature in a header block whose continuation lines are already folded onto one line.
 * A field whose tag list does not parse yields empty tags rather than disappearing, so a caller
 * counting signatures still sees it and every check it would have faced fails.
 */
export function signatures(headers: string): Signature[] {
  return [...headers.matchAll(/^DKIM-Signature:(.*)$/gim)].map(([, raw]) => {
    const parsed = parseTagList(raw!)
    const tags = parsed.ok ? parsed.tags : null
    const canon = parseCanonicalization(compact(tags, "c") || null) ?? {
      header: "simple" as const,
      body: "simple" as const,
    }
    return {
      raw: raw!,
      d: compact(tags, "d"),
      s: compact(tags, "s"),
      bh: compact(tags, "bh"),
      b: compact(tags, "b"),
      h: parseSignedHeaderList(compact(tags, "h")),
      headerCanon: canon.header,
      bodyCanon: canon.body,
      l: compact(tags, "l") || null,
      x: Number(compact(tags, "x")) || null,
      alg: compact(tags, "a") || "rsa-sha256",
    }
  })
}
