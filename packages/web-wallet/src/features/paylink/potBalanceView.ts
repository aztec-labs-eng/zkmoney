/**
 * A pot's balance as this wallet computes it: the chain's slots and holdings, plus the adds no slot
 * holds yet, from this wallet's own scans. Shown at once; the chain counts them in the next run.
 */
import type { SplitLinkStatus } from "@obsidion/core/types"
import { potBalance, type PotBalance, type SIPADepositRecord } from "@obsidion/front-core"
import { potDepositTally } from "./potDeposits"

export function potBalanceOf(args: {
  status: Pick<SplitLinkStatus, "slots" | "held" | "ended"> &
    Partial<Pick<SplitLinkStatus, "contributions">>
  fragment: string
  decimals: number
  /** A pot that saves: the arrivals its last pass left uncredited. */
  arrivals?: readonly { memberIndex: number; amount: bigint; parked: boolean }[]
  /** A DAI pot: this wallet's deposit records. */
  records?: readonly SIPADepositRecord[]
}): PotBalance {
  const { status } = args
  const tally = args.records
    ? potDepositTally(args.records, args.fragment, status.slots.length, args.decimals)
    : undefined
  return potBalance({
    slots: status.slots,
    held: status.held,
    ended: !!status.ended,
    arrivals: [...(args.arrivals ?? [])],
    ...(status.contributions && { credited: status.contributions }),
    // An ended DAI pot paid its deposits by address out with it.
    byAddress: status.ended ? [] : tally?.byMember ?? [],
    inFlight: tally?.inFlight ?? [],
  })
}
