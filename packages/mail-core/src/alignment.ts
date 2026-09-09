import { isFreemail } from "./freemail"
import type { RawHeader } from "./message"
import { organizationalDomain } from "./psl"
import type { DkimAlignment, DkimVerification, SenderVerification } from "./types"

const DOMAIN = /^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$/

export type FromDomainResult =
  | { readonly ok: true; readonly domain: string; readonly address: string }
  | { readonly ok: false; readonly reason: string }

/**
 * The From domain a reader is shown. Ambiguity is refused rather than resolved: a second From
 * header or a second address lets a signer cover one of them while the client renders the other,
 * which is the whole attack alignment exists to stop.
 */
export function extractFromDomain(headers: readonly RawHeader[]): FromDomainResult {
  const from = headers.filter((header) => header.lowerName === "from")
  if (from.length === 0) return { ok: false, reason: "no From header" }
  if (from.length > 1) return { ok: false, reason: `${from.length} From headers` }

  const { addresses, angleGroups } = splitAddressList(unfold(from[0]!.value))
  if (addresses.length === 0) return { ok: false, reason: "From header has no address" }
  if (addresses.length > 1)
    return { ok: false, reason: `From header lists ${addresses.length} addresses` }
  // Two bracketed addresses without a comma: no two clients agree on which one they render.
  if (angleGroups > 1)
    return { ok: false, reason: `From header has ${angleGroups} bracketed addresses` }

  const address = addresses[0]!
  const at = address.lastIndexOf("@")
  if (at === -1) return { ok: false, reason: `From address "${address}" has no domain` }
  const domain = address
    .slice(at + 1)
    .toLowerCase()
    .replace(/\.$/, "")
  if (!DOMAIN.test(domain))
    return { ok: false, reason: `From domain "${domain}" is not a domain name` }
  return { ok: true, domain, address }
}

/**
 * DMARC-style alignment. Relaxed (organizational domains equal) is DMARC's default; strict is exact
 * equality and needs no PSL, so it is reported separately and never carries an approximation.
 */
export function checkAlignment(fromDomain: string, signingDomain: string): DkimAlignment {
  const from = fromDomain.toLowerCase().replace(/\.$/, "")
  const signing = signingDomain.toLowerCase().replace(/\.$/, "")
  const fromOrg = organizationalDomain(from)
  const signingOrg = organizationalDomain(signing)

  if (from === signing) {
    return {
      aligned: true,
      mode: "strict",
      fromDomain: from,
      signingDomain: signing,
      fromOrganizational: fromOrg.organizational,
      signingOrganizational: signingOrg.organizational,
      approximated: false,
    }
  }

  const relaxed = fromOrg.organizational === signingOrg.organizational
  return {
    aligned: relaxed,
    mode: relaxed ? "relaxed" : "none",
    fromDomain: from,
    signingDomain: signing,
    fromOrganizational: fromOrg.organizational,
    signingOrganizational: signingOrg.organizational,
    approximated: relaxed && !(fromOrg.ruleKnown && signingOrg.ruleKnown),
  }
}

function unfold(value: string): string {
  return value.replace(/\r\n(?=[ \t])/g, "")
}

/** Splits on commas outside quoted strings, angle brackets and comments. */
function splitAddressList(value: string): { addresses: string[]; angleGroups: number } {
  const parts: string[] = []
  let current = ""
  let quoted = false
  let angle = false
  let comment = 0
  let angleGroups = 0

  for (let i = 0; i < value.length; i++) {
    const ch = value[i]!
    if (quoted) {
      if (ch === "\\") current += value[++i] ?? ""
      else if (ch === '"') quoted = false
      else current += ch
      continue
    }
    if (comment > 0) {
      if (ch === "(") comment++
      else if (ch === ")") comment--
      continue
    }
    if (ch === '"') {
      quoted = true
      continue
    }
    if (ch === "(") {
      comment++
      continue
    }
    if (ch === "<") {
      angle = true
      angleGroups++
      current = "" // a display name before the brackets is not part of the address
      continue
    }
    if (ch === ">") {
      angle = false
      continue
    }
    if (ch === "," && !angle) {
      parts.push(current)
      current = ""
      continue
    }
    current += ch
  }
  parts.push(current)

  const addresses = parts
    .map((part) => part.replace(/[ \t\r\n]/g, ""))
    .filter((part) => part !== "")
  return { addresses, angleGroups }
}

/**
 * The verdict narrowed to what a payment commitment may bind.
 *
 * Only `verified-and-aligned` yields a verified sender, and only a verified sender yields a binding
 * scope. Everything else binds nothing, which is what stops an offer to pay being drawn from a
 * signature that says nothing about the payee.
 */
export function senderVerification(verification: DkimVerification): SenderVerification {
  const { fromAddress, fromDomain } = verification
  const freemail = fromDomain === null ? false : isFreemail(fromDomain)
  const verifiedSender = verification.outcome === "verified-and-aligned"

  if (!verifiedSender) {
    return { fromAddress, fromDomain, verifiedSender: false, bindingScope: null, freemail }
  }
  if (freemail && fromAddress === null) {
    return { fromAddress, fromDomain, verifiedSender: true, bindingScope: null, freemail }
  }
  return {
    fromAddress,
    fromDomain,
    verifiedSender: true,
    bindingScope: freemail ? "address" : "domain",
    freemail,
  }
}
