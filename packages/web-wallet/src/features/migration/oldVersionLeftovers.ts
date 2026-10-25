/**
 * Funds an old version still holds that no balance here shows: a Savings move that version closed
 * before it finished, and a payment link nobody claimed there.
 */
import {
  getActiveNetworkId,
  savingsMoveOfWithdrawal,
  type SavingsMoveRecord,
  type WithdrawalRecord,
} from "@obsidion/front-core"
import { paylinkStatusIsUnspent } from "../paylink/creatorLinkActions"
import { isStrandedSavingsMove, savingsMoveFigure } from "../savings/SavingsMoveRow"
import type { ActivityRowView } from "../../ui/screens/activityView"

export interface OldVersionLeftovers {
  /** What stranded Savings moves left there, in 18-decimal USD. */
  savings: bigint
  /** What unclaimed payment links hold there, in 18-decimal USD. */
  links: bigint
  linkCount: number
}

const CENT = 10n ** 16n

export function oldVersionLeftovers(o: {
  moves: readonly SavingsMoveRecord[]
  burns: readonly WithdrawalRecord[]
  rows: readonly ActivityRowView[]
  sharePrice?: bigint
}): OldVersionLeftovers {
  const network = getActiveNetworkId()?.toLowerCase()
  let savings = 0n
  for (const burn of o.burns) {
    const own = savingsMoveOfWithdrawal(burn)
    if (!own) continue
    const move =
      o.moves.find((m) => m.withdrawalLocalId === burn.localId) ??
      ({ ...own, startTime: burn.startTime } as SavingsMoveRecord)
    if (isStrandedSavingsMove(move, burn))
      savings += savingsMoveFigure(move, "main", o.sharePrice, burn) ?? 0n
  }
  const links = o.rows.filter(
    (row) =>
      row.status === "success" &&
      !!row.paylinkStatus &&
      paylinkStatusIsUnspent(row.paylinkStatus) &&
      !!network &&
      !!row.paylinkRow?.networkId &&
      row.paylinkRow.networkId.toLowerCase() !== network,
  )
  const linkUsd = links.reduce((sum, row) => {
    const token = row.paylinkRow!.token
    return sum + BigInt(Math.round((token?.amount ?? 0) * (token?.price || 1) * 100)) * CENT
  }, 0n)
  return { savings, links: linkUsd, linkCount: links.length }
}
