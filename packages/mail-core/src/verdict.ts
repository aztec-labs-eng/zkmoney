/**
 * The verdict a caller holding a domain the mail is supposed to have come from wants: did the
 * signature verify, does it cover that domain, and which reconstruction made the body hash match.
 *
 * A projection of `verifyMessage`, never a second verifier. Gateway repair is wired in here because
 * every message through an inbound gateway needs it; a caller that wants the raw delivered body
 * checked instead passes its own `bodyCandidates`.
 */

import { checkAlignment } from "./alignment"
import { decodeBase64 } from "./bytes"
import { parseCanonicalization } from "./canonicalize"
import { webCrypto } from "./crypto"
import { parseMessage } from "./message"
import { matchBody, repairCandidates } from "./repair"
import { parseDkimSignature } from "./tags"
import type { DkimResult, DkimSummaryOutcome, DkimVerification } from "./types"
import { verifyMessage, type VerifyOptions } from "./verify"

export interface VerifyResult {
  ok: boolean
  reason: string
  repair: string | null
  aligned: boolean
  signingDomain: string
  selector: string
  /**
   * The body the signature actually covers, which is the repaired one wherever a gateway edited the
   * message. Null unless `ok`. Anything read out of a body - an amount, an IBAN - has to come from
   * here rather than from the delivered bytes, or it is unsigned content.
   */
  body: string | null
}

/**
 * One stable phrase per way a signature can fail, because callers gate and log on these. An outcome
 * with no entry keeps the verifier's own sentence, which names the specific tag or key at fault.
 */
const REASONS: Partial<Record<DkimSummaryOutcome, string>> = {
  "rejected-l-tag": "l= tag rejected",
  "expired": "signature expired",
  "selector-missing": "selector not in DNS",
}

function reasonOf(verification: DkimVerification, winner: DkimResult | undefined): string {
  if (verification.outcome === "hash-mismatch") {
    return winner?.mismatchAt === "signature" ? "signature mismatch" : "body hash mismatch"
  }
  return REASONS[verification.outcome] ?? verification.reason
}

/** Organizational alignment over the Public Suffix List. Errs toward NOT aligned. */
export function aligned(signingDomain: string, fromDomain: string | null): boolean {
  if (!fromDomain) return false
  return checkAlignment(fromDomain, signingDomain).aligned
}

/** Null when the message carries no DKIM-Signature at all, which is not the same as one that failed. */
export async function verify(
  raw: Uint8Array,
  fromDomain: string | null,
  options: VerifyOptions = {},
): Promise<VerifyResult | null> {
  const verification = await verifyMessage(raw, {
    bodyCandidates: repairCandidates,
    ...(fromDomain === null ? {} : { alignAgainst: fromDomain }),
    ...options,
  })
  if (verification.outcome === "no-signature") return null

  const winner = verification.signatures.find(
    (signature) => signature.outcome === verification.outcome,
  )
  const ok =
    verification.outcome === "verified-and-aligned" ||
    verification.outcome === "verified-but-unaligned"

  return {
    ok,
    reason: ok ? "verified" : reasonOf(verification, winner),
    repair: verification.repair,
    aligned: winner?.alignment?.aligned ?? false,
    signingDomain: winner?.signingDomain ?? "",
    selector: winner?.selector ?? "",
    body: ok ? verification.signedBody : null,
  }
}

/**
 * The body a signature on this message actually covers, or null when none does.
 *
 * No key and no signature check: a candidate whose canonical form hashes to a signed `bh=` IS the
 * signed body, since producing a different one is a SHA-256 collision. Anything read out of a
 * message - an amount, an account number - has to come from here rather than from the delivered
 * bytes, which a relay may have written to after signing. Whether that signature verifies at all is
 * a separate question, and the caller's gate.
 */
export async function signedBody(
  raw: Uint8Array,
  options: Pick<VerifyOptions, "crypto" | "bodyCandidates"> = {},
): Promise<string | null> {
  const engine = options.crypto ?? webCrypto
  const message = parseMessage(raw)
  const candidatesOf = options.bodyCandidates ?? repairCandidates

  for (const header of message.headers) {
    if (header.lowerName !== "dkim-signature") continue
    const parsed = parseDkimSignature(header.value)
    // An l= tag signs only a prefix, so its "signed body" is not the body anyone should read.
    if (!parsed.ok || parsed.tags.bodyHash === null || parsed.tags.bodyLength !== null) continue
    const canonicalization = parseCanonicalization(parsed.tags.canonicalization)
    const bodyHash = decodeBase64(parsed.tags.bodyHash)
    if (canonicalization === null || bodyHash === null) continue

    const hit = await matchBody(bodyHash, canonicalization.body, candidatesOf(message.body), engine)
    if (hit !== null) return hit.body
  }
  return null
}
