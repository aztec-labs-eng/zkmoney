/** How a Sky escrow move reads on its row and sheet: its state and its dollars. */
import {
  SHARE,
  isStrandedSavingsMove,
  savingsMoveLabel,
  savingsValue,
  useStore,
} from "@obsidion/front-core"
import type { SavingsMoveRecord, WithdrawalRecord } from "@obsidion/front-core"
import { sharesUsd } from "@obsidion/front-core/holdings"
import type { StatusLabel } from "@obsidion/web-ds"
import { fmt } from "../../../lib/fmt"
import { useSession } from "../../../session/session"
import { shortL1Addr } from "../../../ui/format"
import type { SavingsAccount } from "../AccountSwitcher"
import copy from "./escrow.copy"

/**
 * One state from submit until the destination claims the deposit; none once claimed. A move whose
 * escrow's DAI was recovered ends there.
 */
export function escrowMoveStatus(
  move: SavingsMoveRecord,
  burn?: WithdrawalRecord,
): StatusLabel | undefined {
  if (burn?.phase === "failed") return "Failed"
  if (move.recovered) return "Recovered"
  if (move.deposit?.claimed) return undefined
  if (isStrandedSavingsMove(move, burn)) return "Needs recovery"
  return savingsMoveLabel(move.direction)
}

/** Where a recovered move's funds went. */
export const recoveredTo = (move: SavingsMoveRecord): string | undefined =>
  move.recovered && fmt(copy.recoveredTo, { address: shortL1Addr(move.recovered.to) })

/**
 * The dollars a move shows as `perspective` sees it. sUSDS shares are priced at the vault's share
 * price, never shown as a count; a figure with no price or record yet is unknown.
 */
export function escrowMoveFigure(
  move: SavingsMoveRecord,
  perspective: SavingsAccount,
  sharePrice?: bigint,
): bigint | undefined {
  const into = move.direction === "in"
  const credit = into === (perspective === "savings")
  const priced = (shares: string) =>
    sharePrice === undefined ? undefined : savingsValue(BigInt(shares), sharePrice)
  // A credit into Savings is what the move put in, fixed from its quote.
  if (into && credit) {
    if (move.net !== undefined) return BigInt(move.net)
    return move.deposit ? priced(move.deposit.amount) : BigInt(move.amount)
  }
  if (credit && move.deposit) return BigInt(move.deposit.amount)
  // A move out's debit: the USDS the vault paid for its shares, once read.
  if (!into && move.vault) return BigInt(move.vault.assets)
  const quoted = credit ? move.net : move.value
  if (quoted !== undefined) return BigInt(quoted)
  return into ? BigInt(move.amount) : priced(move.amount)
}

/** The vault's USD per `SHARE`, once read; undefined where the session has no escrow. */
export function useEscrowSharePrice(): bigint | undefined {
  const figure = useStore(useSession().legacyHoldings, (held) => held[0]?.figure)
  return figure && sharesUsd(SHARE, figure)
}
