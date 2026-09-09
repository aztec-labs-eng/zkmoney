/**
 * Turns the DKIM lane's verdict into the badge's view-model.
 *
 * The one rule: never resolve upward. Where the pieces needed to justify a verdict are missing, the
 * result degrades to unverified rather than keeping the outcome's word for it, because the only
 * failure that matters here is a row wearing more confidence than the evidence carries.
 */
import type { DkimVerification } from "../types"
import type { VerificationResult } from "./types"

export function verificationFromDkim(result: DkimVerification): VerificationResult {
  const payeeDomain = result.fromDomain
  const match = result.signatures.find((signature) => signature.outcome === result.outcome)

  switch (result.outcome) {
    case "verified-and-aligned":
    case "verified-but-unaligned": {
      // Both claims name a signing domain, so without alignment there is no claim to make.
      const alignment = match?.alignment
      if (!alignment) return { status: "unverified", outcome: "malformed", payeeDomain }
      return result.outcome === "verified-and-aligned"
        ? { status: "aligned", signingDomain: alignment.signingDomain }
        : {
            status: "unaligned",
            signingDomain: alignment.signingDomain,
            payeeDomain: alignment.fromDomain,
          }
    }
    case "hash-mismatch":
      return { status: "tampered", payeeDomain }
    default:
      return { status: "unverified", outcome: result.outcome, payeeDomain }
  }
}
