/**
 * The flip's pure rules, mirrored from packages/contracts/doubler/contracts/flip_request/src/main.nr: the secret its
 * keys derive from, the terms its address commits to, and its notes.
 */
import { Fr } from "@aztec-labs/aztec.js/fields"
import { poseidon2Hash, poseidon2HashWithSeparator } from "@aztec-labs/foundation/crypto/poseidon"
import { AztecAddress } from "@aztec-labs/stdlib/aztec-address"
import { WalletError } from "@obsidion/core/errors"
import { DRAND_EVMNET_GENESIS, SETTLE_DELAY } from "../doubler/doublerGame.js"
import type { FlipRequestLink, FlipRequestTerms, FlipStatus } from "./types.js"

// Frozen 4-byte ASCII separator ("FLRQ"). Changing it moves every request's flip.
const FLIP_SECRET_SEPARATOR = 0x464c5251

/** The contract's `OPEN`, `PENDING`, `HEADS` and `TAILS`. */
const OUTCOMES: Record<number, Exclude<FlipStatus, "unopened">> = {
  0: "open",
  1: "pending",
  2: "heads",
  3: "tails",
}

/** The secret a request's flip keys derive from: anyone holding the request computes it, as anyone holding it reads the flip. */
export function flipRequestSecret(requestId: Fr): Promise<Fr> {
  return poseidon2HashWithSeparator([requestId], FLIP_SECRET_SEPARATOR)
}

/** The terms a request opts in to: its own, on drand evmnet's clock with the production settle delay. */
export function flipRequestTerms(link: Pick<FlipRequestLink, "requester" | "token" | "amount">): FlipRequestTerms {
  if (link.amount <= 0n) throw new WalletError("flipRequest.invalid", "an any-amount request cannot flip")
  return {
    requester: link.requester,
    token: link.token,
    amount: link.amount,
    drandGenesis: DRAND_EVMNET_GENESIS,
    settleDelay: SETTLE_DELAY,
  }
}

/** FlipRequest's `terms_hash`: a Poseidon2 hash of `Terms.pack()`, the instance's immutables hash. */
export function flipTermsHash(terms: FlipRequestTerms): Promise<Fr> {
  return poseidon2Hash([
    terms.requester.toField(),
    terms.token.toField(),
    new Fr(terms.amount),
    new Fr(terms.drandGenesis),
    new Fr(terms.settleDelay),
  ])
}

/** The contract's `Flip` note as the utility view returns it. */
export interface RawFlip {
  stake: bigint
  payer: AztecAddress
  outcome: bigint | number
}

/** The contract's `Terms` note as the utility view returns it. */
export interface RawTerms {
  requester: AztecAddress
  token: AztecAddress
  amount: bigint
  drand_genesis: bigint
  settle_delay: bigint
}

export function decodeFlip(raw: RawFlip): { stake: bigint; payer: AztecAddress; status: Exclude<FlipStatus, "unopened"> } {
  const status = OUTCOMES[Number(raw.outcome)]
  if (!status) throw new WalletError("invariant", `a flip note has outcome ${raw.outcome}`)
  return { stake: BigInt(raw.stake), payer: raw.payer, status }
}

export function decodeTerms(raw: RawTerms): FlipRequestTerms {
  return {
    requester: raw.requester,
    token: raw.token,
    amount: BigInt(raw.amount),
    drandGenesis: BigInt(raw.drand_genesis),
    settleDelay: BigInt(raw.settle_delay),
  }
}

/** Whether two terms are the same opt-in. */
export function sameTerms(a: FlipRequestTerms, b: FlipRequestTerms): boolean {
  return (
    a.requester.equals(b.requester) &&
    a.token.equals(b.token) &&
    a.amount === b.amount &&
    a.drandGenesis === b.drandGenesis &&
    a.settleDelay === b.settleDelay
  )
}

/** The zero address: no payer yet. */
export const NO_PAYER = AztecAddress.ZERO
