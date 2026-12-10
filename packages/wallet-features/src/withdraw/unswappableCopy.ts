/**
 * What to tell someone whose withdrawal escrow holds funds its run cannot deliver. A swap escrow
 * refuses a fill below its slippage floor and an ETH recipient that rejects ETH; which one it is
 * cannot be read off the record, so the copy names both and ends on the exit that is left. A
 * bridge-out whose bridge refunded holds the refund instead.
 */
import type { WithdrawalRecord } from "@obsidion/front-core/headless"
import { coinFigure } from "../format"

/** What front-core's `isBridgeRefund` and `escrowLeg` read off a stuck escrow's record. */
export interface StuckEscrow {
  bridgeRefund: boolean
  /** The record holds the leg a recovery needs. */
  recoverable: boolean
}

/** The token a stuck escrow holds, as the exit names it. */
export const escrowHeldSymbol = (
  record: WithdrawalRecord,
  { bridgeRefund }: Pick<StuckEscrow, "bridgeRefund">,
): string => (bridgeRefund ? record.swapOutput ?? "DAI" : "DAI")

/**
 * `atomic` base units of the token a stuck escrow holds, as the exit shows them, such as what a
 * recovery moved. Undefined when the record lacks that token's decimals.
 */
export function escrowHeldFigure(
  record: WithdrawalRecord,
  escrow: Pick<StuckEscrow, "bridgeRefund">,
  atomic: bigint,
): string | undefined {
  const decimals = escrow.bridgeRefund ? record.swapOutputDecimals : record.tokenDecimals
  if (decimals === undefined) return undefined
  return coinFigure(atomic, decimals, escrowHeldSymbol(record, escrow))
}

export function unswappableCopy(record: WithdrawalRecord, escrow: StuckEscrow): string {
  const payout = record.stablecoinPayout
  if (payout?.output === "DAI") {
    return "This withdrawal hasn't been released: the ETH price may be out of date, or no relayer has released it yet. You can take it as DAI without the ETH for gas, sent to an Ethereum address of your choice, or wait."
  }
  if (payout) {
    return `The swap into ${payout.output} hasn't paid out: the swap may be under its minimum, or no relayer has released it yet. You can take this withdrawal as DAI instead, sent to an Ethereum address of your choice, or wait.`
  }
  const held = escrowHeldSymbol(record, escrow)
  const refund = escrow.bridgeRefund ? record.bridgeOut : undefined
  const cause = refund
    ? `The bridge to ${refund.chainName} couldn't deliver and returned the ${held} to the escrow.`
    : record.swapOutput === "ETH"
    ? "The swap into ETH can't complete right now: the pool price is outside the escrow's limit, or the recipient address can't receive ETH."
    : `The swap into ${
        record.swapOutput ?? "the chosen asset"
      } can't complete right now: the pool price is outside the escrow's limit.`
  const exit = !escrow.recoverable
    ? `The ${held} is safe in the escrow, but recovering it needs details this wallet didn't store.`
    : refund
    ? `The ${held} is safe in the escrow. You can recover it by sending it to an Ethereum address of your choice.`
    : "The DAI is safe in the escrow. You can recover it by sending it to an Ethereum address of your choice, or wait for the price to return."
  return `${cause} ${exit}`
}
