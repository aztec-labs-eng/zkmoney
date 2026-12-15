import { createContext, useContext } from "react"
import { WalletError } from "@obsidion/front-core"
import type { CardSnapshot } from "@obsidion/sdk/card"
import type { CardController } from "@obsidion/wallet-features/flows/card/cardController"

/** What each card screen reads: the controller, and the snapshot that its query polls. */
export interface CardView {
  controller: CardController
  /** The last snapshot. Undefined until the first read lands. */
  snapshot: CardSnapshot | undefined
  /** The snapshot failed to load, and no earlier one exists. */
  failed: boolean
}

export const CardContext = createContext<CardView | null>(null)

export function useCard(): CardView {
  const view = useContext(CardContext)
  if (!view) throw new WalletError("invariant", "useCard needs a CardContext")
  return view
}
