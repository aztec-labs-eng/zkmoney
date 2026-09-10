/**
 * `invoice_destination::finalize`, mirrored, so a claim can be reduced without the escrow.
 *
 * The escrow publishes `iban_hash` by reducing the destination state the leaves folded, and that
 * state is public input on the claim the leaves proved. Reducing it here reads the same number out
 * of the same proofs, one circuit earlier - which is what lets the account be shown, and held
 * against the account printed on the document, while the escrow's own witness is still missing.
 *
 * ONE implementation, imported by both the pay page and the end-to-end harness. A second copy of
 * this rule is a divergence between what a payer is shown and what the escrow would publish.
 *
 * The rule is the circuit's: an IBAN answered once wins; a UK pair needs both halves; a slot
 * answered twice with different values counts as unanswered, because a body that says two things
 * says nothing.
 */

import type { DestState } from "../prove/tree/claim"
import { hashFields, tag } from "./fields"

/** `invoice_destination::UK_ACCOUNT_LEN` and `UK_SORT_LEN`. Constants, hashed in regardless. */
const UK_ACCOUNT_LEN = 8n
const UK_SORT_LEN = 8n
const TAG_UK = tag("eip/uk")

export type Destination =
  | { named: true; hash: bigint; via: "IBAN" | "UK account" }
  | { named: false; refusal: string }

export function finalizeDestination(dest: DestState): Destination {
  const iban = BigInt(dest.iban)
  const sort = BigInt(dest.sort)
  const account = BigInt(dest.account)

  if (iban !== 0n && !dest.ibanSplit) return { named: true, hash: iban, via: "IBAN" }
  if (sort !== 0n && !dest.sortSplit && account !== 0n && !dest.accountSplit) {
    return {
      named: true,
      hash: hashFields([TAG_UK, UK_ACCOUNT_LEN, account, UK_SORT_LEN, sort]),
      via: "UK account",
    }
  }
  const ambiguous = dest.ibanSplit || dest.sortSplit || dest.accountSplit
  return {
    named: false,
    refusal: ambiguous
      ? "the signed body answered a payout label twice with different values"
      : "the signed body names no payout destination",
  }
}
