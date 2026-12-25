/**
 * What became of each release of a withdrawal, as its detail sheet and the withdraw status screen
 * tell it. All of it is read off the record: a release that shows no payout is never said to have
 * paid.
 */
import {
  tokenAmount,
  userReleaseSucceeded,
  withdrawalMessages,
  type WithdrawalMessage,
  type WithdrawalMessageFields,
  type WithdrawalRecord,
} from "@obsidion/front-core/headless"
import { displayTokenSymbol } from "@obsidion/core/constants"
import { formatUnits, type Address, type Hex } from "viem"
import { WITHDRAWAL_PHASE_COPY } from "../../withdraw/withdrawalPhase"
import copy from "../../withdraw/WithdrawalDetailModal.copy"

/** `released` is a release L1 shows, with nothing to say whom it paid. */
export type ReleaseState = "releasing" | "released" | "paid" | "recovered"

/** The L1 txs a message's release is shown by. */
export interface ReleaseTxs {
  /** The one that released it. */
  l1TxHash?: Hex
  /** The one the user sent for it, by a manual release. */
  userTxHash?: Hex
}

/** One release of several, in the words and figures of its rows. */
export interface ReleaseRow extends ReleaseTxs {
  state: ReleaseState
  status: string
  /** What the burn sent to it. */
  amount: string
  /** What it paid, to whomever it paid. */
  payout?: string
  recoveredTo?: Address
}

/**
 * A manual release still `pending` may have been replaced or dropped, and its hash is then the only
 * way to look it up, so the hash is shown until L1 names the tx that released the message. One that
 * reverted released nothing.
 */
export function releaseTxs(message: WithdrawalMessage): ReleaseTxs {
  const { outcome, manualRelease } = message
  const l1TxHash = outcome?.l1TxHash
  const open = manualRelease?.state === "pending" && !l1TxHash
  return {
    l1TxHash,
    userTxHash: open || userReleaseSucceeded(message) ? manualRelease?.hash : undefined,
  }
}

const stateOf = ({ released, outcome }: WithdrawalMessage): ReleaseState =>
  !released ? "releasing" : !outcome || outcome.kind === "unknown" ? "released" : outcome.kind

const statusOf = (state: ReleaseState, message: WithdrawalMessage): string => {
  switch (state) {
    case "releasing":
      return userReleaseSucceeded(message)
        ? copy.waiting.finalization
        : WITHDRAWAL_PHASE_COPY.finalizing_l1.status
    case "released":
      return copy.released
    case "paid":
      return WITHDRAWAL_PHASE_COPY.done.status
    case "recovered":
      return WITHDRAWAL_PHASE_COPY.recovered.status
  }
}

/**
 * Each release of a burn that sent L1 several messages, in the burn's order. Empty for a burn of
 * one, whose sheet is about its one release, and while there is none to wait for: before the burn
 * mined, and after it failed.
 */
export function releaseRows(record: WithdrawalRecord): ReleaseRow[] {
  const messages = withdrawalMessages(record)
  if (messages.length < 2 || record.phase === "submitting" || record.phase === "failed") return []
  const symbol = displayTokenSymbol(record.tokenSymbol)
  const figure = (atomic: string) =>
    `${tokenAmount(formatUnits(BigInt(atomic), record.tokenDecimals))} ${symbol}`
  return messages.map((message) => {
    const { amount, outcome } = message
    const state = stateOf(message)
    return {
      ...releaseTxs(message),
      state,
      status: statusOf(state, message),
      amount: amount === undefined ? symbol : figure(amount),
      payout: outcome && outcome.kind !== "unknown" ? figure(outcome.payout) : undefined,
      recoveredTo: outcome?.kind === "recovered" ? outcome.beneficiary : undefined,
    }
  })
}

/** How much of a withdrawal a recovery sent to another address, so its recipient never gets it. */
export function recoveredShare(record: WithdrawalMessageFields): "all" | "part" | undefined {
  const messages = withdrawalMessages(record)
  const recovered = messages.filter(({ outcome }) => outcome?.kind === "recovered")
  if (!recovered.length) return undefined
  return recovered.length === messages.length ? "all" : "part"
}
