import { useMemo } from "react"
import { selectHoldingRows } from "@obsidion/front-core"
import { useSession } from "../../session/session"
import { ICONS } from "../parts/CoinIcon/coinIcons"
import type { VaultFace, VaultFaces } from "../../ui/activity/ActivityFeedEntry/ActivityFeedEntry"
import { holdingFace } from "./HoldingLineRow/HoldingLineRow"
import { useSavings } from "@obsidion/wallet-features/flows/savings/useSavings"

/** Savings' vaults, named as the Savings page names them. */
export function useVaults(): readonly ({ id: string } & VaultFace)[] {
  const session = useSession()
  const savings = useSavings(session)
  const { holdingCopy } = session.page.config
  return useMemo(
    () =>
      selectHoldingRows(savings, holdingCopy).map((row) => ({
        id: row.id,
        name: holdingFace(row).title,
        coin: row.symbol === undefined ? undefined : ICONS[row.symbol],
      })),
    [savings, holdingCopy],
  )
}

export function useVaultFaces(): VaultFaces {
  const vaults = useVaults()
  return useMemo(() => new Map(vaults.map((v) => [v.id, v])), [vaults])
}
