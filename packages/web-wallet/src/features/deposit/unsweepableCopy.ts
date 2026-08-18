/**
 * What to tell someone holding a deposit no sweep can move. A sweep moves the whole balance, the
 * pool keeps the fee, and the cap applies to what it forwards — so the window is
 * `fee < gross ≤ cap + fee` and the record's own numbers name the reason at either end of it.
 * Between them the cause is not in the record, so the copy offers the likeliest one without
 * claiming it. All three end on the exit that is left.
 */
import { formatUnits } from "viem"
import { DEFAULT_DECIMALS } from "@obsidion/core/constants"
import { TX_AMOUNT_CAP } from "@obsidion/sdk"
import { depositAmounts, type SIPADepositRecord } from "@obsidion/front-core"

type UnsweepableRecord = Pick<
  SIPADepositRecord,
  "amount" | "netAmount" | "fee" | "tokenSymbol" | "messageSecret"
>

const CAP_DISPLAY = formatUnits(TX_AMOUNT_CAP, DEFAULT_DECIMALS)

export function unsweepableCopy(record: UnsweepableRecord): string {
  const { feeKnown, grossAtomic, feeAtomic, feeDisplay } = depositAmounts(record)
  // Only the forwarded amount meets the cap, so a known fee raises the ceiling by exactly that
  // much; without one the gross is the best stand-in the record offers.
  const forwarded = feeKnown ? grossAtomic - feeAtomic : grossAtomic
  let cause: string
  if (feeKnown && grossAtomic <= feeAtomic) {
    cause = `This deposit is at or below the network's deposit fee (${feeDisplay} ${record.tokenSymbol}), so it can't be moved into your private balance.`
  } else if (forwarded > TX_AMOUNT_CAP) {
    cause = `This deposit is over the network's per-transaction deposit cap (${CAP_DISPLAY} ${record.tokenSymbol}), so it can't be moved into your private balance.`
  } else {
    cause =
      "This deposit can't be moved into your private balance automatically. Its deposit address may already have been used once."
  }
  // The note's message secret is half the recovery key: without it nothing can sign the exit.
  const exit = record.messageSecret
    ? "You can recover the funds by sending them back out to an Ethereum address you control."
    : "Recovering the funds needs details this wallet hasn't discovered yet. Check back later."
  return `${cause} ${exit}`
}
