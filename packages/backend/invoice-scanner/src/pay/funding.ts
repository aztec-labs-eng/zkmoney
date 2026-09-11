/**
 * The funding leg of a bank payout: the tenant's own funds land on the address Bridge named.
 *
 * Bridge quotes a source amount in the source token, and `toAddress` is where exactly that amount
 * has to arrive on L1. A unit short leaves the invoice unpaid; a unit over is lost in the buffer. So
 * the leg is an L2->L1 withdrawal sized so that the recipient lands `deposit.amount` to the base unit
 * after everything L1 takes on the way, and it runs only when the funding token IS the source token.
 * A funding token that differs needs the exact-output escrow (`settlementEscrow.ts`); this leg refuses
 * it rather than approximating.
 *
 * The withdrawal is asynchronous: the burn is mined on L2 at once, the release on L1 waits for the
 * burn's epoch to be proven and a processor to finalize it. `fundDeposit` returns at the burn and
 * advances the intent to `escrowed`; `watchDelivery` advances it to `funded` once L1 has released.
 */

import { isAddress, type Hex } from "viem"

import type { DepositInstruction } from "./payout.js"
import { advance, type PaymentIntent } from "./intent.js"
import { fromBaseUnits, toBaseUnits, type TokenRef } from "./token.js"

/** What the funding token is on L1, in Bridge's names for the rail and the stablecoin. */
export interface FundingSource {
  chain: string
  currency: string
}

/** A chain that can move the funding token from L2 to an L1 address and say when it landed. */
export interface FundingChain {
  source: FundingSource
  /** The funding token as the L2 holds it. Its decimals decide what amounts are representable. */
  token: TokenRef
  /**
   * Burn on L2 so that `recipient` receives exactly `amount` on L1. What the burn carries on top
   * (tips, cuts) is the chain's to know; `burned` reports it.
   */
  withdraw(args: {
    recipient: Hex
    amount: bigint
  }): Promise<{ txHash: string; withdrawalId: Hex; burned: bigint }>
  /** Whether L1 has released the withdrawal to its recipient, and in which tx when known. */
  released(args: {
    withdrawalId: Hex
    recipient: Hex
    amount: bigint
  }): Promise<{ released: false } | { released: true; l1TxHash: Hex | null }>
  /** The recipient's L1 balance of the funding token. */
  balanceOf(recipient: Hex): Promise<bigint>
}

export type FundingRefusal =
  | "deposit is on another chain"
  | "funding token is not the transfer's source token"
  | "deposit amount does not fit the funding token"
  | "deposit address is not an L1 address"
  | "deposit needs a memo, which a withdrawal cannot carry"

export class FundingRefused extends Error {
  constructor(readonly refusal: FundingRefusal, readonly detail?: string) {
    super(detail ? `${refusal}: ${detail}` : refusal)
    this.name = "FundingRefused"
  }
}

export type FundingState = "burned" | "delivered"

export interface FundingRecord {
  intentId: string
  transferId: string
  toAddress: Hex
  /** Bridge's figure, and the same figure as whole base units of the funding token. */
  amount: string
  baseUnits: string
  token: TokenRef
  /** The L2 burn. */
  l2TxHash: string
  withdrawalId: Hex
  /** What the burn carried: the amount plus what L1 deducts before the recipient. */
  burned: string
  burnedAt: number
  state: FundingState
  /** Set once L1 released. `balance` is what the recipient held right after. */
  l1: { txHash: Hex | null; balance: string; deliveredAt: number } | null
}

/** The chain and stablecoin must be the funding token's own, or the leg cannot be exact. */
export function assertFundingSource(deposit: DepositInstruction, chain: FundingChain): void {
  if (deposit.chain.toLowerCase() !== chain.source.chain.toLowerCase()) {
    throw new FundingRefused(
      "deposit is on another chain",
      `${deposit.chain}, the funding token is on ${chain.source.chain}`,
    )
  }
  if (deposit.currency.toLowerCase() !== chain.source.currency.toLowerCase()) {
    throw new FundingRefused(
      "funding token is not the transfer's source token",
      `transfer funds in ${deposit.currency}, the funding token stands for ${chain.source.currency}`,
    )
  }
}

/**
 * Bridge's decimal figure as whole base units of the funding token, or a refusal. More places than
 * the token holds cannot be sent; it is never rounded.
 */
export function fundingBaseUnits(amount: string, token: TokenRef): bigint {
  let units: string
  try {
    units = toBaseUnits(amount, token.decimals)
  } catch (err) {
    throw new FundingRefused(
      "deposit amount does not fit the funding token",
      err instanceof Error ? err.message : String(err),
    )
  }
  if (BigInt(units) === 0n) {
    throw new FundingRefused("deposit amount does not fit the funding token", `${amount} is zero`)
  }
  // The round trip is the exactness claim, stated once here rather than trusted from the conversion.
  const [whole, fraction = ""] = amount.split(".")
  const canonical = fraction.replace(/0+$/, "")
  const back = fromBaseUnits(units, token.decimals)
  if (back !== (canonical ? `${whole}.${canonical}` : whole)) {
    throw new FundingRefused(
      "deposit amount does not fit the funding token",
      `${amount} reads back as ${back}`,
    )
  }
  return BigInt(units)
}

export function fundingRecipient(deposit: DepositInstruction): Hex {
  if (!isAddress(deposit.toAddress, { strict: false })) {
    throw new FundingRefused("deposit address is not an L1 address", deposit.toAddress)
  }
  if (deposit.memo) {
    throw new FundingRefused("deposit needs a memo, which a withdrawal cannot carry", deposit.memo)
  }
  return deposit.toAddress as Hex
}

/** Every check that costs nothing, before anything moves. */
export function assertFundable(deposit: DepositInstruction, chain: FundingChain): void {
  assertFundingSource(deposit, chain)
  fundingRecipient(deposit)
  fundingBaseUnits(deposit.amount, chain.token)
}

export interface FundingRequest {
  intent: PaymentIntent
  deposit: DepositInstruction
  chain: FundingChain
  now?: () => number
}

/**
 * Burn on L2 towards the deposit address. Returns once the burn is mined with the intent at
 * `escrowed`. A throw before the burn leaves the intent where it was and nothing moved; the chain
 * throws after the burn only if it cannot read the burn back, and then the tx hash is in the error.
 */
export async function fundDeposit(
  request: FundingRequest,
): Promise<{ intent: PaymentIntent; record: FundingRecord }> {
  const { intent, deposit, chain } = request
  const now = request.now ?? (() => Math.floor(Date.now() / 1000))

  // Before anything moves: an intent that cannot reach `escrowed` must not be funded.
  advance(intent, "escrowed")
  assertFundingSource(deposit, chain)
  const recipient = fundingRecipient(deposit)
  const amount = fundingBaseUnits(deposit.amount, chain.token)

  const burn = await chain.withdraw({ recipient, amount })

  const record: FundingRecord = {
    intentId: intent.id,
    transferId: deposit.transferId,
    toAddress: recipient,
    amount: deposit.amount,
    baseUnits: amount.toString(),
    token: chain.token,
    l2TxHash: burn.txHash,
    withdrawalId: burn.withdrawalId,
    burned: burn.burned.toString(),
    burnedAt: now(),
    state: "burned",
    l1: null,
  }
  return { intent: advance(intent, "escrowed"), record }
}

export interface DeliveryWatch {
  pollMs?: number
  timeoutMs?: number
  now?: () => number
}

/** L1 has not released within the wait. The burn stands; a later poll can still see it land. */
export class DeliveryTimeout extends Error {
  constructor(readonly record: FundingRecord, waitedMs: number) {
    super(
      `withdrawal ${record.withdrawalId} not released on L1 after ${Math.round(waitedMs / 1000)}s`,
    )
    this.name = "DeliveryTimeout"
  }
}

/**
 * Poll L1 until the withdrawal is released, then read what the recipient holds. The record comes
 * back `delivered` with the balance; whether that balance is the exact amount is the caller's
 * assertion, because a recipient may have held funds before this leg.
 */
export async function watchDelivery(
  chain: FundingChain,
  record: FundingRecord,
  options: DeliveryWatch = {},
): Promise<FundingRecord> {
  const pollMs = options.pollMs ?? 5_000
  const timeoutMs = options.timeoutMs ?? 30 * 60_000
  const now = options.now ?? (() => Math.floor(Date.now() / 1000))
  const started = Date.now()
  const args = {
    withdrawalId: record.withdrawalId,
    recipient: record.toAddress,
    amount: BigInt(record.baseUnits),
  }
  for (;;) {
    const release = await chain.released(args)
    if (release.released) {
      const balance = await chain.balanceOf(record.toAddress)
      return {
        ...record,
        state: "delivered",
        l1: { txHash: release.l1TxHash, balance: balance.toString(), deliveredAt: now() },
      }
    }
    if (Date.now() - started >= timeoutMs) throw new DeliveryTimeout(record, Date.now() - started)
    await new Promise((resolve) => setTimeout(resolve, pollMs))
  }
}
