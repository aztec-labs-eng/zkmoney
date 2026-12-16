/**
 * What to tell someone holding a deposit no sweep can move. A sweep moves the whole balance, the
 * record's `fee` is the whole floor that comes off it, and the per-operation ceiling applies to what
 * is forwarded, so the window is `fee < gross ≤ ceiling + fee` and the record's own numbers name the
 * reason at either end of it.
 * Between them the cause is not in the record, so the copy offers the likeliest one without
 * claiming it. All three end on the exit that is left; the floor case also names the top-up.
 *
 * The ceiling is the portal's `TX_AMOUNT_CAP()`, an internal protocol figure that is never shown;
 * without it the copy names no cause at that end. Refill cannot lift it, so that case says waiting
 * will not help and points to the published per-deposit limit instead. An investing asset's deposit
 * counts in the asset's units, so its limit is that ceiling and the fee, in those units.
 */
import { WALLET_TOKEN_SYMBOL } from "@obsidion/core/constants"
import type { DepositAmounts, SipaDeposit } from "@obsidion/front-core/headless"
import { assetFigure } from "../format"
import {
  DEPOSIT_LIMIT_BASIS,
  formatPublicLimit,
  nominalValuationNote,
} from "../limits/publicLimitWords"

type UnsweepableRecord = Pick<SipaDeposit, "messageSecret"> &
  Partial<Pick<SipaDeposit, "tokenSymbol">>

export interface UnsweepableFacts {
  /** The record's `depositAmounts` in the row token's decimals, which `txAmountCap` is in. */
  amounts: Pick<DepositAmounts, "feeKnown" | "grossAtomic" | "feeAtomic" | "feeDisplay">
  /** Whether the deposit address received ETH. */
  nativeEth: boolean
  txAmountCap?: bigint
  /** Set when the deposit settles in an investing asset's token: its symbol and decimals. */
  asset?: { unit: string; decimals: number }
}

export function unsweepableCopy(
  record: UnsweepableRecord,
  { amounts, nativeEth, txAmountCap, asset }: UnsweepableFacts,
): string {
  const { feeKnown, grossAtomic, feeAtomic, feeDisplay } = amounts
  const symbol = asset?.unit ?? (record.tokenSymbol || WALLET_TOKEN_SYMBOL)
  // The fee is met by the token sent, scaled by its decimals alone.
  const feeLabel = `${feeDisplay} ${symbol}`
  // Only the forwarded amount meets the ceiling, so a known fee raises it by exactly that much;
  // without one the gross is the best stand-in the record offers.
  const forwarded = feeKnown ? grossAtomic - feeAtomic : grossAtomic
  // The note's message secret is half the recovery key: without it nothing can sign the exit.
  const recovery = record.messageSecret
    ? "recover the money by sending it back out to an Ethereum address you control."
    : undefined
  const undiscovered =
    "Recovering the money needs details this wallet hasn't discovered yet. Check back later."
  // ETH an investing asset's row wraps is a deposit like any other.
  if (nativeEth && !asset) {
    const cause =
      "This deposit address received ETH, which can't be moved into your private balance."
    return `${cause} ${recovery ? `You can ${recovery}` : undiscovered}`
  }
  if (feeKnown && grossAtomic <= feeAtomic) {
    // A sweep takes the whole balance once it exceeds the fee, and the relayer re-queues a SIPA on
    // any later transfer into it, so a top-up releases the deposit with no further action. That is
    // the first way out; recovery is the alternative.
    const topUp = `Sending more to the same deposit address, so it holds more than ${feeLabel} in total, lets it move automatically.`
    const exit = recovery ? `Alternatively, you can ${recovery}` : undiscovered
    return `This deposit is at or below the network's deposit fee (${feeLabel}), so it can't be moved into your private balance. ${topUp} ${exit}`
  }
  const limit =
    asset && txAmountCap !== undefined
      ? `${assetFigure(
          txAmountCap + feeAtomic,
          asset.decimals,
          asset.unit,
        )} ${DEPOSIT_LIMIT_BASIS}.`
      : `${formatPublicLimit()} ${DEPOSIT_LIMIT_BASIS}. ${nominalValuationNote(symbol)}`
  const cause =
    txAmountCap !== undefined && forwarded > txAmountCap
      ? `This deposit is larger than the network can process in one deposit, so it can't be moved into your private balance. Waiting won't change this. Each deposit is limited to ${limit}`
      : "This deposit can't be moved into your private balance automatically. Its deposit address may already have been used once."
  const exit = recovery ? `You can ${recovery}` : undiscovered
  return `${cause} ${exit}`
}
