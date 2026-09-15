/**
 * What a closed invoice proof settles, read the way the escrow reads it.
 *
 * The claim the leaves fold to (the page roots, for a PDF) publishes a destination state, a
 * candidate chain and its count, and the largest figure. The records that open the chain are
 * rebuilt here and held to it, and the escrow's own scorer is run over them, so the amount and
 * currency below are the ones `assert_settles` will hold the terms to. Nothing here comes from
 * the reader: a figure it read is compared against these, never substituted for them.
 */

import { readBoundClaim } from "../prove/tree/bound"
import { candidateList, pageCandidateList, type CandidateRecord } from "../prove/tree/candidates"
import { foldClaims } from "../prove/tree/claim"
import { planLeaves } from "../prove/tree/plan"
import { MIN_MARGIN, pick, settleCurrency } from "../prove/tree/score"
import type { StoredProof } from "../prove/queue/store"
import { finalizeDestination, type Destination } from "./destination"
import { toDecimal, unpackCurrency } from "./money"

export type ProvedAmount =
  /** The escrow's pick, with a margin it accepts. */
  | { state: "picked"; minor: bigint; currency: string; value: string; margin: number }
  /** The proof found no currency figure at all. */
  | { state: "none" }
  /** Two figures score too close for the escrow to pay either. */
  | { state: "ambiguous"; margin: number }
  /** The records do not open the chain, the pick is bare under no single document currency, or it names a currency the leaves never write. */
  | { state: "refused"; refusal: string }

/** A figure set the escrow would open: every state but a refused list. */
export type SettledAmount = Exclude<ProvedAmount, { state: "refused" }>
export type SettledFigures = Omit<ProvedFigures, "amount"> & { amount: SettledAmount }

export interface ProvedFigures {
  /** Where the figures and the account were read: the signed text, or the pages of the PDF. */
  source: "body" | "pdf"
  amount: ProvedAmount
  destination: Destination
  /** `invoice_dkim::payee_field` values the proof published, body's then the pages'. Zero for none. */
  senderCommits: bigint[]
}

/**
 * `proof` must be closed: every seam checked and the digest held to `bh=`. For a text invoice the
 * signed body is read on demand, since the records are rebuilt by sweeping it.
 */
export async function provedFigures(
  proof: StoredProof,
  signedBody: () => Promise<Uint8Array>,
): Promise<ProvedFigures> {
  const whole = proof.boundBody
    ? readBoundClaim(proof.boundBody.root.publicInputs).range
    : foldClaims(proof.leaves.map((leaf) => leaf.claim))

  const pages = proof.attachment?.pages
  if (proof.attachment) {
    if (!pages?.proved) throw new Error("the PDF pages are not proved")
    // A stored claim's field elements crossed the wire as hex strings (`jsonSafe`).
    const roots = pages.proof.roots.map((root) => ({
      candChainIn: BigInt(root.claim.candChainIn),
      candChainOut: BigInt(root.claim.candChainOut),
      candCount: Number(root.claim.candCount),
    }))
    const flat = proof.attachmentCandidates
    return {
      source: "pdf",
      amount: flat
        ? pickAmount(
            () => pageCandidateList(roots, flat),
            BigInt(pages.proof.largest),
            // A proof saved before the pages published a mask names no document currency.
            pages.proof.currencyMask ?? 0,
          )
        : { state: "refused", refusal: "the saved proof has no candidate records; prove it again" },
      destination: finalizeDestination(pages.proof.dest),
      senderCommits: [BigInt(whole.senderCommit), BigInt(pages.proof.senderCommit)],
    }
  }

  const body = await signedBody()
  return {
    source: "body",
    amount: pickAmount(
      () => candidateList(body, planLeaves(body), whole.candChainOut, whole.candCount).records,
      BigInt(whole.maxMinor),
      whole.currencyMask,
    ),
    destination: finalizeDestination(whole.dest),
    senderCommits: [BigInt(whole.senderCommit)],
  }
}

/** `records` rebuilds the list and throws where the escrow would refuse to open it. */
function pickAmount(
  records: () => CandidateRecord[],
  maxMinor: bigint,
  currencyMask: number,
): ProvedAmount {
  try {
    const list = records()
    if (list.length === 0) return { state: "none" }
    const picked = pick(list, maxMinor)
    const currency = unpackCurrency(BigInt(settleCurrency(picked.currency, currencyMask)))
    if (currency === null) {
      return { state: "refused", refusal: "the proof picks a currency the leaves never write" }
    }
    if (picked.margin < MIN_MARGIN) return { state: "ambiguous", margin: picked.margin }
    return {
      state: "picked",
      minor: picked.amount,
      currency,
      value: toDecimal(picked.amount, currency),
      margin: picked.margin,
    }
  } catch (error) {
    return { state: "refused", refusal: error instanceof Error ? error.message : String(error) }
  }
}
