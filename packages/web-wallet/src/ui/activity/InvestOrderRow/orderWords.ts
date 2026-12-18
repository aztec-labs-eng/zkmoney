import type { MoveRecord, SavingsMoveEta } from "@obsidion/front-core/headless"
import { fmt } from "@obsidion/wallet-features/fmt"
import type { InvestOrderRow } from "@obsidion/wallet-features/flows/invest/investTrade"
import { shortL1Addr } from "@obsidion/wallet-features/flows/l1Address"
import copy from "@obsidion/wallet-features/invest/InvestOrders/InvestOrders.copy"
import { savingsEtaCopy } from "@obsidion/wallet-features/savings/savingsEta"

/** An order's row in words: its title, what it waits on or how it ended, and its figure. */
export type InvestOrderWords = InvestOrderRow & { title: string; detail: string; amount: string }

export function investOrderWords(
  row: InvestOrderRow,
  move: Pick<MoveRecord, "recoveredTo">,
  symbol: string,
  eta?: SavingsMoveEta,
): InvestOrderWords {
  const { side, status, burned, landed, estimate } = row
  const title = fmt(
    status === "done"
      ? copy.done[side]
      : status === "open" || status === "unrun"
      ? copy.open[side]
      : copy.undone[side],
    { symbol },
  )
  const detail = {
    open: eta ? savingsEtaCopy(eta) : copy.usual,
    unrun: copy.unrun,
    done: copy.finished,
    recovered: move.recoveredTo
      ? fmt(copy.recovered, { amount: burned, address: shortL1Addr(move.recoveredTo) })
      : copy.finished,
    failed: copy.failed,
    stranded: copy.stranded,
  }[status]
  const amount =
    landed === undefined ? burned : fmt(estimate ? copy.estimate : copy.credit, { amount: landed })
  return { ...row, title, detail, amount }
}
