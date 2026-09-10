import { checkAlignment, extractFromDomain } from "./alignment"
import { binaryToBytes, decodeBase64 } from "./bytes"
import { canonicalizeHeaderField, parseCanonicalization } from "./canonicalize"
import type { Canonicalization } from "./canonicalize"
import { webCrypto, type MailCoreCrypto } from "./crypto"
import { lookupKeyRecord } from "./dns"
import type { DkimKeyRecord, DohOptions, KeyRecordLookup } from "./dns"
import { parseMessage } from "./message"
import type { ParsedMessage, RawHeader } from "./message"
import { matchBody, repairCandidates, type Repair } from "./repair"
import { parseDkimSignature, parseSignedHeaderList, stripSignatureValue } from "./tags"
import type {
  BodyHashStatus,
  DkimAlignment,
  DkimOutcome,
  DkimResult,
  DkimResultBase,
  DkimSignatureTags,
  DkimVerification,
  SignedPreimage,
} from "./types"
import { isVerifiedSender } from "./types"

/** Below this an RSA signature is forgeable, so a pass would mean nothing. */
const RSA_MIN_MODULUS_BITS = 1024

export type KeyLookup = (selector: string, domain: string) => Promise<KeyRecordLookup>

export interface VerifyOptions {
  /** Milliseconds since the epoch. Injectable so x= handling is testable. */
  readonly now?: number
  readonly doh?: DohOptions
  readonly lookupKey?: KeyLookup
  /** DMARC's default is relaxed alignment; set this to demand d= equal the From domain exactly. */
  readonly requireStrictAlignment?: boolean
  /**
   * Verify a signature whose `x=` has passed, instead of refusing it unread.
   *
   * RFC 6376 3.5 lets a verifier treat an expired signature as invalid, and that is the default,
   * because `x=` is the signer instructing us not to rely on it for live authentication. But an
   * invoice is a historical fact rather than a login: the question is whether this supplier sent
   * these bytes, and the RSA answer to that does not rot. A mailbox holds invoices older than any
   * signer's window, and refusing them unread reports "not verified" for mail that verifies fine.
   *
   * Nothing is weakened by setting this. Every other check still runs, and `expiresAt` is still
   * reported, so a caller can see the signature was valid AND that its window has closed. What it
   * must not do is treat that as live authentication.
   */
  readonly allowExpired?: boolean
  /** Hashing and RSA. Defaults to WebCrypto, which browsers and Node both publish. */
  readonly crypto?: MailCoreCrypto
  /**
   * Reconstructions to try against `bh=` where an inbound gateway edited the body. Any candidate
   * that hashes correctly IS the signed body — a different one would be a SHA-256 collision.
   */
  readonly bodyCandidates?: (body: string) => readonly Repair[]
  /**
   * Check alignment against this domain rather than the message's own From. For a caller holding a
   * domain the message is supposed to have come from, where the From header alone is not the claim.
   */
  readonly alignAgainst?: string
}

/**
 * Verifies every DKIM-Signature on a raw RFC 5322 message.
 *
 * Gmail's own Authentication-Results header is deliberately never read: it is a claim by the
 * message store about work someone else did, and trusting it would make the whole module theatre.
 */
export async function verifyMessage(
  raw: Uint8Array,
  options: VerifyOptions = {},
): Promise<DkimVerification> {
  const message = parseMessage(raw)
  const from = extractFromDomain(message.headers)
  const fromDomain = from.ok ? from.domain : null
  const fromAddress = from.ok ? from.address : null
  const signatures = message.headers.filter((header) => header.lowerName === "dkim-signature")

  if (signatures.length === 0) {
    return {
      outcome: "no-signature",
      reason: from.ok ? "no DKIM-Signature header" : `no DKIM-Signature header; ${from.reason}`,
      fromDomain,
      fromAddress,
      signatures: [],
      signedBody: null,
      repair: null,
      preimage: null,
    }
  }

  const evaluated: Evaluated[] = []
  for (const header of signatures) {
    evaluated.push(
      await verifySignature(
        message,
        header,
        from.ok ? from.domain : null,
        from.ok ? null : from.reason,
        options,
      ),
    )
  }
  return summarise(evaluated, fromDomain, fromAddress)
}

export { isVerifiedSender }

/**
 * Whether a signature covers a named header.
 *
 * `Content-Type` is the one worth asking about. It carries the multipart boundary, so a signature
 * that leaves it out signs the body's bytes while letting a relay restate how they divide into
 * parts. Anything that selects a part to read, rather than sweeping the whole body, is trusting a
 * value nobody signed. Real senders do sign it, Google and SES and SendGrid among them, so refusing
 * the ones that do not costs little.
 */
export function coversHeader(result: DkimResult, name: string): boolean {
  const listed = result.tags?.signedHeaders
  return listed === null || listed === undefined
    ? false
    : parseSignedHeaderList(listed).includes(name.toLowerCase())
}

interface Draft {
  /** Set when `allowExpired` waived a closed `x=` window, so the result still reports it. */
  expiresAt?: number
  signingDomain: string | null
  selector: string | null
  algorithm: string | null
  fromDomain: string | null
  tags: DkimSignatureTags | null
  alignment: DkimAlignment | null
  bodyHash: BodyHashStatus
  testingMode: boolean
  dnssecValidated: boolean
  repair: string | null
}

type Extras = Pick<DkimResultBase, "mismatchAt" | "bodyLength" | "expiresAt">

/** One signature's verdict, plus the body it covers. The body never rides on the verdict itself:
 *  a result is stored and broadcast, and a megabyte of body has no business travelling with it.
 *  The preimage is held apart for the same reason, and because only a verified one means anything. */
interface Evaluated {
  result: DkimResult
  signedBody: string | null
  preimage: SignedPreimage | null
}

/**
 * The one cast in this file. Every variant of `DkimResult` narrows fields the draft holds as
 * nullable, and the checks that made them non-null are spread across `verifySignature` rather than
 * expressed in its types. Consumers still get the narrowing, which is where it earns its keep.
 */
function finish(
  draft: Draft,
  outcome: DkimOutcome,
  reason: string,
  extras: Extras = {},
): Evaluated {
  return {
    result: { ...draft, ...extras, outcome, reason } as DkimResult,
    signedBody: null,
    preimage: null,
  }
}

async function verifySignature(
  message: ParsedMessage,
  header: RawHeader,
  fromDomain: string | null,
  fromError: string | null,
  options: VerifyOptions,
): Promise<Evaluated> {
  const engine = options.crypto ?? webCrypto
  const draft: Draft = {
    signingDomain: null,
    selector: null,
    algorithm: null,
    fromDomain,
    tags: null,
    alignment: null,
    bodyHash: "not-checked",
    testingMode: false,
    dnssecValidated: false,
    repair: null,
  }

  const parsed = parseDkimSignature(header.value)
  if (!parsed.ok) return finish(draft, "malformed", `DKIM-Signature: ${parsed.reason}`)
  const tags = parsed.tags
  draft.tags = tags
  draft.signingDomain = tags.domain
  draft.selector = tags.selector
  draft.algorithm = tags.algorithm

  const missing = requiredTags(tags)
  if (missing.length > 0)
    return finish(draft, "malformed", `DKIM-Signature lacks ${missing.join(", ")}`)
  if (tags.version !== "1")
    return finish(draft, "malformed", `unknown DKIM version "${tags.version}"`)

  // l= lets anything appended after the signed prefix ride along unsigned. There is no safe way to
  // present that to a reader, so the signature is refused rather than partially honoured.
  if (tags.bodyLength !== null) {
    return finish(
      draft,
      "rejected-l-tag",
      `signature covers only ${tags.bodyLength} body octets (l= tag)`,
      { bodyLength: tags.bodyLength },
    )
  }

  const algorithm = parseAlgorithm(tags.algorithm!)
  if (algorithm === null) return finish(draft, "malformed", `unparseable a= "${tags.algorithm}"`)
  if (algorithm.keyType === "ed25519") {
    return finish(draft, "unsupported-algorithm", "ed25519-sha256 signatures are not verified here")
  }
  if (algorithm.hash !== "sha256") {
    return finish(draft, "unsupported-algorithm", `${tags.algorithm} is too weak to rely on`)
  }

  const canonicalization = parseCanonicalization(tags.canonicalization)
  if (canonicalization === null) {
    return finish(draft, "malformed", `unknown c= "${tags.canonicalization}"`)
  }

  const signedHeaders = parseSignedHeaderList(tags.signedHeaders!)
  // Without From in h= the signature says nothing about the sender a reader is shown.
  if (!signedHeaders.includes("from")) {
    return finish(draft, "malformed", "h= does not cover the From header")
  }

  if (tags.queryMethods !== null && !queryMethodsUsable(tags.queryMethods)) {
    return finish(draft, "malformed", `no supported q= method in "${tags.queryMethods}"`)
  }

  const identityError = checkIdentity(tags.identity, tags.domain!)
  if (identityError !== null) return finish(draft, "malformed", identityError)

  if (fromDomain === null) return finish(draft, "malformed", fromError ?? "From header unusable")
  draft.alignment = checkAlignment(options.alignAgainst ?? fromDomain, tags.domain!)

  const timing = checkTiming(tags, options.now ?? Date.now())
  // A malformed x= or t= is still fatal; only the window itself is waivable.
  if (timing !== null && !(options.allowExpired && timing.outcome === "expired")) {
    return finish(draft, timing.outcome, timing.reason, timing.extras ?? {})
  }
  if (timing !== null) draft.expiresAt = timing.extras?.expiresAt as number | undefined

  const bodyHash = decodeBase64(tags.bodyHash!)
  if (bodyHash === null) return finish(draft, "malformed", "bh= is not valid base64")
  const signature = decodeBase64(tags.signature!)
  if (signature === null) return finish(draft, "malformed", "b= is not valid base64")

  // Repair is the default, not an opt-in. A verifier that does not attempt it reports
  // "hash-mismatch" for ordinary gateway-edited mail, and that reads as tampering. Speculative
  // candidates are safe because the signed `bh=` is the only referee: a reconstruction that hashes
  // correctly IS the original, since producing a different one is a SHA-256 collision.
  const candidates = (options.bodyCandidates ?? repairCandidates)(message.body)
  const hit = await matchBody(bodyHash, canonicalization.body, candidates, engine)
  draft.bodyHash = hit === null ? "mismatch" : "match"
  draft.repair = hit === null || hit.name === "none" ? null : hit.name

  const lookup = options.lookupKey ?? ((s, d) => lookupKeyRecord(s, d, options.doh))
  const key = await lookup(tags.selector!, tags.domain!)
  if (key.status === "dns-error") return finish(draft, "dns-error", key.reason)
  if (key.status === "no-record") {
    // Selector rotation, not tampering. The body hash is still worth reporting alongside.
    const suffix = draft.bodyHash === "mismatch" ? "; the body hash also fails" : ""
    return finish(draft, "selector-missing", `${key.reason}${suffix}`)
  }
  if (key.status === "malformed") return finish(draft, "malformed", key.reason)
  draft.dnssecValidated = key.dnssecValidated

  if (hit === null) {
    return finish(draft, "hash-mismatch", "body hash does not match bh=", { mismatchAt: "body" })
  }

  // The exact bytes the signer ran RSA over. A proof of this signature indexes into them, so they
  // are kept as a string rather than rebuilt from the message by whoever needs them next.
  const preimage =
    signedHeaderBlock(message, header, signedHeaders, canonicalization.header) +
    canonicalizeHeaderField(stripSignatureValue(header.raw), canonicalization.header)
  const signedData = binaryToBytes(preimage)

  let failure: { outcome: DkimOutcome; reason: string } | null = null
  for (const record of key.records) {
    draft.testingMode = record.testingMode
    const attempt = await tryKey(engine, record, signature, signedData)
    if (attempt.kind === "verified") {
      return {
        ...aligned(draft, options),
        signedBody: hit.body,
        preimage: { header: preimage, signature, publicKey: record.publicKey },
      }
    }
    if (attempt.kind === "mismatch") {
      failure = failure ?? {
        outcome: "hash-mismatch",
        reason: "signature does not verify against the published key",
      }
      continue
    }
    failure = failure ?? {
      outcome: attempt.kind === "unsupported" ? "unsupported-algorithm" : "malformed",
      reason: attempt.reason,
    }
  }

  const chosen = failure ?? {
    outcome: "malformed" as DkimOutcome,
    reason: "key record carried no usable key",
  }
  return finish(
    draft,
    chosen.outcome,
    chosen.reason,
    chosen.outcome === "hash-mismatch" ? { mismatchAt: "signature" } : {},
  )
}

function aligned(draft: Draft, options: VerifyOptions): Evaluated {
  const alignment = draft.alignment!
  const strictOnly = options.requireStrictAlignment === true
  if (alignment.aligned && (!strictOnly || alignment.mode === "strict")) {
    const note = alignment.approximated ? " (organizational domain approximated)" : ""
    return finish(
      draft,
      "verified-and-aligned",
      `${alignment.signingDomain} signed for ${alignment.fromDomain} (${alignment.mode})${note}`,
    )
  }
  const { signingDomain, fromDomain } = alignment
  return finish(
    draft,
    "verified-but-unaligned",
    `signature is valid for ${signingDomain}, which does not cover ${fromDomain}`,
  )
}

type KeyAttempt =
  | { readonly kind: "verified" }
  | { readonly kind: "mismatch" }
  | { readonly kind: "unsupported"; readonly reason: string }
  | { readonly kind: "malformed"; readonly reason: string }

async function tryKey(
  engine: MailCoreCrypto,
  record: DkimKeyRecord,
  signature: Uint8Array,
  signedData: Uint8Array,
): Promise<KeyAttempt> {
  if (record.keyType !== "rsa") {
    return { kind: "unsupported", reason: `key record publishes an ${record.keyType} key` }
  }
  if (record.hashAlgorithms !== null && !record.hashAlgorithms.includes("sha256")) {
    return { kind: "unsupported", reason: "key record forbids sha256" }
  }
  if (
    record.serviceTypes !== null &&
    !record.serviceTypes.some((s) => s === "*" || s === "email")
  ) {
    return { kind: "malformed", reason: "key record is not published for email" }
  }

  const attempt = await engine.verifyRsaSha256(
    record.publicKey,
    signature,
    signedData,
    RSA_MIN_MODULUS_BITS,
  )
  switch (attempt.kind) {
    case "verified":
    case "mismatch":
      return { kind: attempt.kind }
    case "unusable-key":
      return { kind: "malformed", reason: attempt.reason }
    case "weak-key":
      return {
        kind: "unsupported",
        reason: `${attempt.bits}-bit RSA key is below the ${RSA_MIN_MODULUS_BITS}-bit floor`,
      }
  }
}

/**
 * Canonical form of the headers named in h=, in h= order. A name listed more times than it appears
 * contributes nothing for the extra listings, which is how a signer nails down that no further
 * copy was added. Repeats are taken from the bottom of the block upward.
 */
function signedHeaderBlock(
  message: ParsedMessage,
  signature: RawHeader,
  names: readonly string[],
  canonicalization: Canonicalization,
): string {
  const consumed = new Map<string, number>()
  let block = ""
  for (const name of names) {
    const seen = consumed.get(name) ?? 0
    consumed.set(name, seen + 1)
    const matches = message.headers.filter(
      (header) => header.lowerName === name && header.index !== signature.index,
    )
    const picked = matches[matches.length - 1 - seen]
    if (picked === undefined) continue
    block += canonicalizeHeaderField(picked.raw, canonicalization) + "\r\n"
  }
  return block
}

function requiredTags(tags: DkimSignatureTags): string[] {
  const required: [string, string | null][] = [
    ["v", tags.version],
    ["a", tags.algorithm],
    ["d", tags.domain],
    ["s", tags.selector],
    ["h", tags.signedHeaders],
    ["bh", tags.bodyHash],
    ["b", tags.signature],
  ]
  return required.filter(([, value]) => value === null || value === "").map(([name]) => `${name}=`)
}

function parseAlgorithm(value: string): { keyType: string; hash: string } | null {
  const parts = value
    .replace(/[ \t\r\n]/g, "")
    .toLowerCase()
    .split("-")
  if (parts.length !== 2 || parts[0] === "" || parts[1] === "") return null
  return { keyType: parts[0]!, hash: parts[1]! }
}

function queryMethodsUsable(value: string): boolean {
  return value
    .split(":")
    .map(
      (method) =>
        method
          .replace(/[ \t\r\n]/g, "")
          .toLowerCase()
          .split("/")[0],
    )
    .includes("dns")
}

/** i= must sit inside d=; otherwise the signature claims an identity its key does not cover. */
function checkIdentity(identity: string | null, domain: string): string | null {
  if (identity === null) return null
  const at = identity.lastIndexOf("@")
  if (at === -1) return `i= "${identity}" has no domain`
  const identityDomain = identity
    .slice(at + 1)
    .replace(/[ \t\r\n]/g, "")
    .toLowerCase()
  const signing = domain.toLowerCase()
  if (identityDomain === signing || identityDomain.endsWith(`.${signing}`)) return null
  return `i= domain "${identityDomain}" is outside d= "${signing}"`
}

function checkTiming(
  tags: DkimSignatureTags,
  nowMs: number,
): { outcome: DkimOutcome; reason: string; extras?: Extras } | null {
  const nowSeconds = Math.floor(nowMs / 1000)
  const expiry = parseSeconds(tags.expiry)
  const timestamp = parseSeconds(tags.timestamp)

  if (tags.expiry !== null && expiry === null)
    return { outcome: "malformed", reason: `unparseable x= "${tags.expiry}"` }
  if (tags.timestamp !== null && timestamp === null) {
    return { outcome: "malformed", reason: `unparseable t= "${tags.timestamp}"` }
  }
  if (expiry !== null && timestamp !== null && expiry <= timestamp) {
    return { outcome: "malformed", reason: "x= is not after t=" }
  }
  // No skew allowance: the signer chose the window.
  if (expiry !== null && nowSeconds > expiry) {
    return {
      outcome: "expired",
      reason: `signature expired at ${new Date(expiry * 1000).toISOString()}`,
      extras: { expiresAt: expiry },
    }
  }
  return null
}

function parseSeconds(value: string | null): number | null {
  if (value === null) return null
  const compact = value.replace(/[ \t\r\n]/g, "")
  if (!/^[0-9]+$/.test(compact)) return null
  const seconds = Number(compact)
  return Number.isSafeInteger(seconds) ? seconds : null
}

/** Aligned passes win; nothing an unaligned or failed signature says can promote the message. */
const SUMMARY_ORDER: readonly DkimOutcome[] = [
  "verified-and-aligned",
  "verified-but-unaligned",
  "hash-mismatch",
  "rejected-l-tag",
  "expired",
  "unsupported-algorithm",
  "malformed",
  "selector-missing",
  "dns-error",
]

function summarise(
  evaluated: readonly Evaluated[],
  fromDomain: string | null,
  fromAddress: string | null,
): DkimVerification {
  const results = evaluated.map((entry) => entry.result)
  for (const outcome of SUMMARY_ORDER) {
    const winner = evaluated.find((entry) => entry.result.outcome === outcome)
    if (winner === undefined) continue
    const others = results.length > 1 ? ` (${results.length} signatures on this message)` : ""
    return {
      outcome,
      reason: `${winner.result.reason}${others}`,
      fromDomain,
      fromAddress,
      signatures: results,
      signedBody: winner.signedBody,
      repair: winner.result.repair,
      preimage: winner.preimage,
    }
  }
  return {
    outcome: "malformed",
    reason: "no signature could be evaluated",
    fromDomain,
    fromAddress,
    signatures: results,
    signedBody: null,
    repair: null,
    preimage: null,
  }
}
