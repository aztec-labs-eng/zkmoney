// hermes-check: skipped until S9 -- ZKM-2271
/**
 * What to tell someone whose withdrawal escrow holds funds its run cannot deliver. A swap escrow
 * refuses a fill below its slippage floor and an ETH recipient that rejects ETH; which one it is
 * cannot be read off the record, so the copy names both and ends on the exit that is left. A
 * bridge-out whose bridge refunded holds the refund instead.
 */
// eslint-disable-next-line @typescript-eslint/no-restricted-imports -- ZKM-2271
import { escrowLeg, isBridgeRefund, type WithdrawalRecord } from "@obsidion/front-core/headless"

/** The token a stuck escrow holds, as the exit names it. */
export const escrowHeldSymbol = (record: WithdrawalRecord): string =>
  isBridgeRefund(record) ? record.swapOutput ?? "DAI" : "DAI"

export function unswappableCopy(record: WithdrawalRecord): string {
  const payout = record.stablecoinPayout
  if (payout?.output === "DAI") {
    return "This withdrawal hasn't been released: the ETH price may be out of date, or no relayer has released it yet. You can take it as DAI without the ETH for gas, sent to an Ethereum address of your choice, or wait."
  }
  if (payout) {
    return `The swap into ${payout.output} hasn't paid out: the swap may be under its minimum, or no relayer has released it yet. You can take this withdrawal as DAI instead, sent to an Ethereum address of your choice, or wait.`
  }
  const held = escrowHeldSymbol(record)
  const refund = isBridgeRefund(record) ? record.bridgeOut : undefined
  const cause = refund
    ? `The bridge to ${refund.chainName} couldn't deliver and returned the ${held} to the escrow.`
    : record.swapOutput === "ETH"
    ? "The swap into ETH can't complete right now: the pool price is outside the escrow's limit, or the recipient address can't receive ETH."
    : `The swap into ${
        record.swapOutput ?? "the chosen asset"
      } can't complete right now: the pool price is outside the escrow's limit.`
  const exit = !escrowLeg(record)
    ? `The ${held} is safe in the escrow, but recovering it needs details this wallet didn't store.`
    : refund
    ? `The ${held} is safe in the escrow. You can recover it by sending it to an Ethereum address of your choice.`
    : "The DAI is safe in the escrow. You can recover it by sending it to an Ethereum address of your choice, or wait for the price to return."
  return `${cause} ${exit}`
}
