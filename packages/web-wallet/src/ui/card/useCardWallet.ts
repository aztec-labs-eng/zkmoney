import { useMemo } from "react"
import { useStore } from "@obsidion/front-core/react"
import type { ServiceState } from "@obsidion/front-core"
import type { CardConfig } from "@obsidion/wallet-features/flows/card/cardConfig"
import type { CardWallet } from "@obsidion/wallet-features/flows/card/createCardWallet"
import { useSession } from "../../session/session"
import { cardWalletService } from "./cardWalletSession"

/** The card wallet of the open session, built once per session and shared by the tab's screens. */
export function useCardWallet(config: CardConfig): {
  state: ServiceState<CardWallet>
  retry(): void
} {
  const session = useSession()
  const built = useMemo(() => cardWalletService(session, config), [session, config])
  return { state: useStore(built), retry: () => built.retry() }
}
