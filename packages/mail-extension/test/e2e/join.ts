/**
 * `invoice_destination::finalize`, mirrored, so a tree's claim can be reduced without the root.
 *
 * The root publishes `iban_hash` by reducing the destination state the leaves folded up the tree,
 * and that state is public input on the tree's own top claim. Reducing it here reads the same
 * number out of the same proof, one circuit earlier - which is what lets the join be checked while
 * the root's other halves are still placeholders.
 *
 * The rule is the circuit's: an IBAN answered once wins; a UK pair needs both halves; a slot
 * answered twice with different values counts as unanswered, because a body that says two things
 * says nothing.
 */

import type { DestState } from "../../src/prove/tree/claim"
import { hashFields, tag } from "../../src/pay/fields"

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
