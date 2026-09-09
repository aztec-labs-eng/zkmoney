/** DKIM canonicalisation (RFC 6376 section 3.4). Inputs and outputs are latin1 octet strings. */

import type { Header } from "./message.ts"

export type Canon = "simple" | "relaxed"

export function isCanon(value: string): value is Canon {
  return value === "simple" || value === "relaxed"
}

export function canonicalizeHeader(header: Header, canon: Canon): string {
  return canon === "simple" ? header.raw + "\r\n" : relaxHeader(header.raw) + "\r\n"
}

/** Lowercase name, unfold, collapse WSP runs to one SP, drop WSP around the colon and at the end. */
export function relaxHeader(raw: string): string {
  const colon = raw.indexOf(":")
  if (colon === -1) return raw.trim().toLowerCase()
  const name = raw.slice(0, colon).trim().toLowerCase()
  const value = raw
    .slice(colon + 1)
    .replace(/\r?\n/g, "")
    .replace(/[ \t]+/g, " ")
    .trim()
  return name + ":" + value
}

export function canonicalizeBody(body: string, canon: Canon): string {
  return canon === "simple" ? simpleBody(body) : relaxedBody(body)
}

/** Trailing empty lines are ignored; the result always ends in exactly one CRLF. */
function simpleBody(body: string): string {
  return body.replace(/(\r\n)+$/, "") + "\r\n"
}

/** As simple, plus per-line WSP collapsing; an empty body canonicalises to nothing at all. */
function relaxedBody(body: string): string {
  const lines = body.split("\r\n").map((line) => line.replace(/[ \t]+/g, " ").replace(/ +$/, ""))
  while (lines.length > 0 && lines[lines.length - 1] === "") lines.pop()
  return lines.length === 0 ? "" : lines.join("\r\n") + "\r\n"
}
