import {
  savingsMoveFigure,
  savingsMoveStatus,
  vaultSwapFigures,
  type HoldingPrice,
  type MoveDirection,
  type MoveRecord,
  type MoveState,
  type SavingsAccount,
  type SavingsMoveEta,
  type SavingsMoveStatus,
} from "@obsidion/front-core/headless"
import { fmt } from "../../fmt"
import { usdAtomicFloor } from "../../format"
import { savingsEtaCopy } from "../../savings/savingsEta"
import { savingsMoveLabel } from "../../savings/savingsMoveLabel"
import shared from "../../savings/savingsMove.copy"
import copy from "../../savings/SavingsMoveRow/SavingsMoveRow.copy"
import { shortL1Addr } from "../l1Address"

/** The vault a priced move names; absent until its asset symbol is read. */
function vaultName(price: HoldingPrice | undefined): string | undefined {
  return price && fmt(shared.vaultName, { symbol: price.assetSymbol })
}

/** Names the vault once its symbol is read, else the account the move went between. */
function moveCounterparty(
  perspective: SavingsAccount,
  direction: MoveDirection,
  vault: string | undefined,
): string {
  if (!vault) return copy.counterparty[perspective][direction]
  if (perspective === "savings") return direction === "in" ? vault : copy.counterparty.savings.out
  return fmt(direction === "in" ? copy.toVault : copy.fromVault, { vault })
}

/** The pill a move shows while it moves or once it ended, in words the activity row styles. */
export type SavingsMoveStatusLabel = ReturnType<typeof statusLabel>

function statusLabel(status: SavingsMoveStatus, move: MoveRecord) {
  switch (status.kind) {
    case "stranded":
      return copy.stranded
    case "failed":
      return shared.failed
    case "recovered":
      return shared.recovered
    case "delayed":
      return shared.delayed
    case "moving":
      return move.intoHoldingId === undefined ? savingsMoveLabel(move.direction) : shared.switching
  }
}

/** One move's row as each front draws it. */
export interface SavingsMoveRowView {
  /** Where the funds went or came from. */
  title: string
  /** The route, or what the move waits on, the time it has left or where it was recovered to. */
  detail: string
  /** The dollars the row shows; undefined until priced. */
  figure: bigint | undefined
  /** `+` a credit, `-` a debit; none on a swap, which stays in Savings. */
  sign: "+" | "-" | ""
  /** The figure with its sign, or a dash until priced. */
  amount: string
  /** Undefined once the funds landed. */
  status: SavingsMoveStatusLabel | undefined
}

/**
 * One move's row as the account `perspective` sees it: a credit on the side the funds land. A swap
 * stays in Savings, so its row shows what left, unsigned. `price` is the move's holding's and
 * `into` a swap's destination's, each once priced; `eta` is how long the move still takes.
 */
export function savingsMoveRow({
  move,
  state,
  perspective,
  price,
  into,
  eta,
}: {
  move: MoveRecord
  state: MoveState
  perspective: SavingsAccount
  price?: HoldingPrice
  into?: HoldingPrice
  eta?: SavingsMoveEta
}): SavingsMoveRowView {
  const vaultSwapped = move.intoHoldingId !== undefined
  const credit = (move.direction === "in") === (perspective === "savings")
  const figure = vaultSwapped
    ? vaultSwapFigures(move, price, into).left
    : savingsMoveFigure(move, perspective, price)
  const sign = vaultSwapped ? "" : credit ? "+" : "-"
  const vault = vaultName(price)
  const route = vaultSwapped
    ? fmt(copy.switchRoute, {
        from: price?.assetSymbol ?? copy.noFigure,
        to: into?.assetSymbol ?? copy.noFigure,
      })
    : fmt(copy.route[move.direction], { vault: vault ?? copy.savings })
  const status = savingsMoveStatus(move, state)
  // The pill names the route or the delay, so the detail carries the time left or the cause.
  const note = move.recoveredTo
    ? fmt(shared.recoveredTo, { address: shortL1Addr(move.recoveredTo) })
    : status?.kind === "delayed"
    ? copy.delay[status.reason]
    : eta && status?.kind === "moving"
    ? savingsEtaCopy(eta)
    : undefined
  return {
    title: vaultSwapped ? copy.switched : moveCounterparty(perspective, move.direction, vault),
    detail: note ?? route,
    figure,
    sign,
    amount: figure === undefined ? copy.noFigure : `${sign}${usdAtomicFloor(figure)}`,
    status: status && statusLabel(status, move),
  }
}
