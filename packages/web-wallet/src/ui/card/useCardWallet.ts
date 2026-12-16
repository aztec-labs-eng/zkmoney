import { useEffect, useRef, useState } from "react"
import type { CardWallet } from "@obsidion/wallet-features/flows/card/createCardWallet"
import type { CardConfig } from "@obsidion/wallet-features/flows/card/cardConfig"
import { useSession } from "../../session/session"
import { openCardWallet } from "./cardWalletSession"

export type CardWalletState =
  | { kind: "loading" }
  | { kind: "failed"; error: unknown }
  | { kind: "ready"; wallet: CardWallet }

/**
 * Builds the card wallet of the open session once and hands it down. A session change builds another.
 * The first read of the Card System runs when the wallet is ready.
 */
export function useCardWallet(config: CardConfig): CardWalletState & { retry(): void } {
  const session = useSession()
  const [state, setState] = useState<CardWalletState>({ kind: "loading" })
  const [attempt, setAttempt] = useState(0)
  const built = useRef<{ session: unknown; attempt: number } | undefined>(undefined)
  useEffect(() => {
    if (built.current?.session === session && built.current.attempt === attempt) return
    built.current = { session, attempt }
    let live = true
    setState({ kind: "loading" })
    openCardWallet(session, config).then(
      (wallet) => {
        if (!live) return
        setState({ kind: "ready", wallet })
        void wallet.controller.refresh()
      },
      (error: unknown) => live && setState({ kind: "failed", error }),
    )
    return () => {
      live = false
      built.current = undefined
    }
  }, [session, config, attempt])
  return { ...state, retry: () => setAttempt((n) => n + 1) }
}
