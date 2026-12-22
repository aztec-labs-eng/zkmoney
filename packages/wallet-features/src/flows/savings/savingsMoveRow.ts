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

function vaultName(price: HoldingPrice | undefined): string | undefined {
  return price && fmt(shared.vaultName, { symbol: price.assetSymbol })
}

function moveCounterparty(
  perspective: SavingsAccount,
  direction: MoveDirection,
  vault: string | undefined,
): string {
  if (!vault) return copy.counterparty[perspective][direction]
  if (perspective === "savings") return direction === "in" ? vault : copy.counterparty.savings.out
  return fmt(direction === "in" ? copy.toVault : copy.fromVault, { vault })
}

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

export interface SavingsMoveRowView {
  title: string
  detail: string
  figure: bigint | undefined
  sign: "+" | "-" | ""
  amount: string
  status: SavingsMoveStatusLabel | undefined
}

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
