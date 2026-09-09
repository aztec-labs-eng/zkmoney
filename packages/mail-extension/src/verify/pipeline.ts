/**
 * DKIM verification as a scan processor.
 *
 * The verifier is `@obsidion/mail-core`, the same one the scanner and the prover run. This file is
 * wiring: bytes in, a verdict small enough to store and broadcast out.
 */

import { verifyMessage, type DkimSummaryOutcome, type DkimVerification } from "@obsidion/mail-core"
import type { MessageProcessor } from "../background/pipeline"

/** One signature, as a scan record carries it. */
export interface SignatureSummary {
  outcome: string
  reason: string
  signingDomain: string | null
  selector: string | null
  aligned: boolean
  bodyHash: string
  dnssecValidated: boolean
  testingMode: boolean
}

/**
 * The verdict a record keeps. Two things are deliberately dropped: the signed body, which can be
 * megabytes, and the raw tag map, which is a `Map` and would cross extension messaging as `{}`.
 */
export interface DkimSummary {
  outcome: DkimSummaryOutcome
  reason: string
  fromDomain: string | null
  fromAddress: string | null
  repair: string | null
  signatures: SignatureSummary[]
}

export function summarise(verification: DkimVerification): DkimSummary {
  return {
    outcome: verification.outcome,
    reason: verification.reason,
    fromDomain: verification.fromDomain,
    fromAddress: verification.fromAddress,
    repair: verification.repair,
    signatures: verification.signatures.map((signature) => ({
      outcome: signature.outcome,
      reason: signature.reason,
      signingDomain: signature.signingDomain,
      selector: signature.selector,
      aligned: signature.alignment?.aligned ?? false,
      bodyHash: signature.bodyHash,
      dnssecValidated: signature.dnssecValidated,
      testingMode: signature.testingMode,
    })),
  }
}

const processor: MessageProcessor = {
  name: "dkim",
  async process({ bytes }) {
    return summarise(await verifyMessage(bytes))
  },
}

export default processor
