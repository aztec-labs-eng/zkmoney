/**
 * DKIM signing and verification (RFC 6376), independent of the extension's own implementation.
 *
 * Deliberately a second implementation: the measurement harness is an oracle. If it called the
 * production verifier it would only prove that code agrees with itself.
 *
 * The central distinction is `cryptoValid` versus `trustworthy`. A signature can be perfectly valid
 * and still say nothing about who sent the mail, which is the case the product turns on.
 */

import { createHash, createSign, createVerify, type KeyObject } from "node:crypto"
import {
  canonicalizeBody,
  canonicalizeHeader,
  isCanon,
  relaxHeader,
  type Canon,
} from "./canonicalize.ts"
import { checkAlignment, type Alignment } from "./alignment.ts"
import {
  addressDomain,
  findHeaders,
  fromOctets,
  headerValue,
  parseAddress,
  selectSignedHeaders,
  type Header,
  type Message,
} from "./message.ts"
import type { KeyStatus, Resolver } from "./resolver.ts"

const SIGNATURE_HEADER = "DKIM-Signature"

export type Failure =
  | "no-signature"
  | "no-from"
  | "multiple-from"
  | "malformed-signature"
  | "unsupported-algorithm"
  | "no-key"
  | "revoked-key"
  | "malformed-key"
  | "dns-error"
  | "body-hash-mismatch"
  | "signature-mismatch"
  | "expired"
  | "body-length-tag"
  | "from-not-signed"
  | "unaligned"

export type SignatureCheck = {
  index: number
  domain: string
  selector: string
  algorithm: string
  headerCanon: Canon
  bodyCanon: Canon
  signedHeaders: string[]
  bodyLengthTag: number | null
  signedAt: number | null
  expiresAt: number | null
  keyStatus: KeyStatus
  /** Checkable without the public key, so a rotated-away selector still yields a body verdict. */
  bodyHashValid: boolean | null
  signatureValid: boolean | null
  expired: boolean
  coversFrom: boolean
  alignment: Alignment | null
  cryptoValid: boolean
  trustworthy: boolean
  failures: Failure[]
}

export type VerifyResult = {
  fromAddress: string | null
  fromDomain: string | null
  fromHeaderCount: number
  signatures: SignatureCheck[]
  /** At least one signature is cryptographically sound. */
  cryptoPass: boolean
  /** At least one sound signature may be attributed to the From domain. */
  verifiedSender: boolean
  bindingScope: "domain" | "address" | null
  /** Signatures exist and every one failed solely because its key is gone or revoked. */
  keyUnavailableOnly: boolean
  failures: Failure[]
}

export function parseTags(raw: string): Map<string, string> {
  const colon = raw.indexOf(":")
  const value = colon === -1 ? raw : raw.slice(colon + 1)
  const tags = new Map<string, string>()
  for (const segment of value.split(";")) {
    const eq = segment.indexOf("=")
    if (eq === -1) continue
    const name = segment.slice(0, eq).trim().toLowerCase()
    if (name === "") continue
    // Folding whitespace inside a tag value is not significant (RFC 6376 section 3.2).
    tags.set(name, segment.slice(eq + 1).replace(/\s+/g, ""))
  }
  return tags
}

/**
 * Empties the `b=` value in place, keeping every other octet. Splicing by tag rather than by regex
 * avoids matching a `b=` that happens to fall inside another tag's base64.
 */
export function blankSignatureValue(raw: string): string {
  const colon = raw.indexOf(":")
  if (colon === -1) return raw
  const rebuilt = raw
    .slice(colon + 1)
    .split(";")
    .map((segment) => {
      const eq = segment.indexOf("=")
      if (eq === -1 || segment.slice(0, eq).trim().toLowerCase() !== "b") return segment
      return segment.slice(0, eq + 1)
    })
    .join(";")
  return raw.slice(0, colon + 1) + rebuilt
}

/** The signature field joins the hash without a trailing CRLF (RFC 6376 section 3.7). */
function canonicalizeSignatureField(raw: string, canon: Canon): string {
  return canon === "simple" ? raw : relaxHeader(raw)
}

function sha256Base64(octets: string): string {
  return createHash("sha256").update(fromOctets(octets)).digest("base64")
}

function foldBase64(value: string): string {
  return (value.match(/.{1,72}/g) ?? [value]).join("\r\n ")
}

export type SignOptions = {
  privateKeyPem: string
  domain: string
  selector: string
  headers: string[]
  headerCanon?: Canon
  bodyCanon?: Canon
  signedAt?: number | null
  expiresAt?: number | null
  /** Emits `l=` covering the body as it stands at signing time. */
  includeBodyLength?: boolean
}

/** Builds a DKIM-Signature field for a message. The caller prepends it. */
export function signMessage(msg: Message, opts: SignOptions): string {
  const headerCanon = opts.headerCanon ?? "relaxed"
  const bodyCanon = opts.bodyCanon ?? "relaxed"
  const canonicalBody = canonicalizeBody(msg.body, bodyCanon)
  const bodyLength = opts.includeBodyLength ? canonicalBody.length : null
  const hashedBody = bodyLength === null ? canonicalBody : canonicalBody.slice(0, bodyLength)

  const tags = [
    "v=1",
    "a=rsa-sha256",
    `c=${headerCanon}/${bodyCanon}`,
    `d=${opts.domain}`,
    `s=${opts.selector}`,
  ]
  if (opts.signedAt != null) tags.push(`t=${opts.signedAt}`)
  if (opts.expiresAt != null) tags.push(`x=${opts.expiresAt}`)
  if (bodyLength !== null) tags.push(`l=${bodyLength}`)
  tags.push(`h=${opts.headers.join(":")}`)
  tags.push(`bh=${sha256Base64(hashedBody)}`)

  // Every fold sits inside the b= value, so the text hashed here is byte-identical to what a
  // verifier reconstructs by emptying that value.
  const unsigned = `${SIGNATURE_HEADER}: ${tags.join("; ")}; b=`
  const selected = selectSignedHeaders(msg, opts.headers)
  const input =
    selected.map((h) => canonicalizeHeader(h, headerCanon)).join("") +
    canonicalizeSignatureField(unsigned, headerCanon)

  const signature = createSign("RSA-SHA256")
    .update(fromOctets(input))
    .sign(opts.privateKeyPem, "base64")
  return unsigned + foldBase64(signature)
}

function verifySignature(key: KeyObject, input: string, signature: string): boolean {
  try {
    return createVerify("RSA-SHA256")
      .update(fromOctets(input))
      .verify(key, Buffer.from(signature, "base64"))
  } catch {
    return false
  }
}

async function checkOne(
  msg: Message,
  field: Header,
  index: number,
  fromDomain: string | null,
  fromHeaderCount: number,
  resolver: Resolver,
  now: number,
): Promise<SignatureCheck> {
  const tags = parseTags(field.raw)
  const failures: Failure[] = []

  const domain = tags.get("d") ?? ""
  const selector = tags.get("s") ?? ""
  const algorithm = tags.get("a") ?? ""
  const signature = tags.get("b") ?? ""
  const bodyHash = tags.get("bh") ?? ""
  const headerList = (tags.get("h") ?? "").split(":").filter((n) => n !== "")
  const [headerCanonRaw = "simple", bodyCanonRaw = "simple"] = (
    tags.get("c") ?? "simple/simple"
  ).split("/")
  const headerCanon: Canon = isCanon(headerCanonRaw) ? headerCanonRaw : "simple"
  const bodyCanon: Canon = isCanon(bodyCanonRaw) ? bodyCanonRaw : "simple"

  const bodyLengthRaw = tags.get("l")
  const bodyLengthTag =
    bodyLengthRaw !== undefined && /^\d+$/.test(bodyLengthRaw) ? Number(bodyLengthRaw) : null
  const signedAt = /^\d+$/.test(tags.get("t") ?? "") ? Number(tags.get("t")) : null
  const expiresAt = /^\d+$/.test(tags.get("x") ?? "") ? Number(tags.get("x")) : null

  const malformed =
    domain === "" ||
    selector === "" ||
    signature === "" ||
    bodyHash === "" ||
    headerList.length === 0
  if (malformed) failures.push("malformed-signature")
  if (algorithm !== "rsa-sha256") failures.push("unsupported-algorithm")

  const expired = expiresAt !== null && now > expiresAt
  if (expired) failures.push("expired")
  if (bodyLengthTag !== null) failures.push("body-length-tag")

  const coversFrom = headerList.some((n) => n.trim().toLowerCase() === "from")
  if (!coversFrom) failures.push("from-not-signed")

  // From is oversigned when verifying: one extra instance joins the hash, so a From prepended after
  // signing breaks the signature instead of being silently ignored (RFC 6376 section 8.15).
  const hashedHeaderList = coversFrom ? [...headerList, "from"] : headerList

  const canonicalBody = canonicalizeBody(msg.body, bodyCanon)
  const hashedBody = bodyLengthTag === null ? canonicalBody : canonicalBody.slice(0, bodyLengthTag)
  const bodyHashValid = malformed ? null : sha256Base64(hashedBody) === bodyHash
  if (bodyHashValid === false) failures.push("body-hash-mismatch")

  let keyStatus: KeyStatus = "missing"
  let signatureValid: boolean | null = null
  if (!malformed && algorithm === "rsa-sha256") {
    const resolved = await resolver(selector, domain)
    keyStatus = resolved.status
    if (resolved.status === "found" && resolved.key) {
      const selected = selectSignedHeaders(msg, hashedHeaderList)
      const input =
        selected.map((h) => canonicalizeHeader(h, headerCanon)).join("") +
        canonicalizeSignatureField(blankSignatureValue(field.raw), headerCanon)
      signatureValid = verifySignature(resolved.key, input, signature)
      if (!signatureValid) failures.push("signature-mismatch")
    } else if (resolved.status === "missing") failures.push("no-key")
    else if (resolved.status === "revoked") failures.push("revoked-key")
    else if (resolved.status === "malformed") failures.push("malformed-key")
    else failures.push("dns-error")
  }

  const alignment = fromDomain && domain ? checkAlignment(domain, fromDomain) : null
  if (alignment && !alignment.aligned) failures.push("unaligned")

  const cryptoValid = signatureValid === true && bodyHashValid === true && !expired
  const trustworthy =
    cryptoValid &&
    coversFrom &&
    bodyLengthTag === null &&
    fromHeaderCount === 1 &&
    alignment !== null &&
    alignment.aligned

  return {
    index,
    domain,
    selector,
    algorithm,
    headerCanon,
    bodyCanon,
    signedHeaders: headerList,
    bodyLengthTag,
    signedAt,
    expiresAt,
    keyStatus,
    bodyHashValid,
    signatureValid,
    expired,
    coversFrom,
    alignment,
    cryptoValid,
    trustworthy,
    failures,
  }
}

export async function verifyMessage(
  msg: Message,
  resolver: Resolver,
  now: number = Math.floor(Date.now() / 1000),
): Promise<VerifyResult> {
  const fromHeaders = findHeaders(msg, "From")
  // The first From is what a mail client shows; more than one is unresolvable, never benign.
  const fromAddress = fromHeaders[0] ? parseAddress(headerValue(fromHeaders[0].raw)) : null
  const fromDomain = fromAddress ? addressDomain(fromAddress) : null

  const failures: Failure[] = []
  if (fromHeaders.length === 0) failures.push("no-from")
  if (fromHeaders.length > 1) failures.push("multiple-from")

  const fields = findHeaders(msg, SIGNATURE_HEADER)
  if (fields.length === 0) failures.push("no-signature")

  const signatures: SignatureCheck[] = []
  for (const [index, field] of fields.entries()) {
    signatures.push(
      await checkOne(msg, field, index, fromDomain, fromHeaders.length, resolver, now),
    )
  }

  const trusted = signatures.find((s) => s.trustworthy)
  const keyUnavailableOnly =
    signatures.length > 0 &&
    signatures.every(
      (s) =>
        (s.keyStatus === "missing" || s.keyStatus === "revoked") &&
        s.bodyHashValid === true &&
        !s.expired,
    )

  return {
    fromAddress,
    fromDomain,
    fromHeaderCount: fromHeaders.length,
    signatures,
    cryptoPass: signatures.some((s) => s.cryptoValid),
    verifiedSender: trusted !== undefined,
    bindingScope: trusted?.alignment?.bindingScope ?? null,
    keyUnavailableOnly,
    failures,
  }
}
