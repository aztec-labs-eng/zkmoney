/** The page's wallet request as a sheet renders it: the stall that offers a way back, and the refusal. */
import { useEffect, useState } from "react"
import { WALLET_PROMPT_STALL_MS } from "@obsidion/front-core"
import { useStore } from "@obsidion/front-core/react"
import { useSession } from "./session"

/** True once `waiting` has held for `ms` without a break. */
export function useWalletPromptStall(waiting: boolean, ms = WALLET_PROMPT_STALL_MS): boolean {
  const [stalled, setStalled] = useState(false)
  // eslint-disable-next-line local/effect-hook -- ZKM-1945
  useEffect(() => {
    if (!waiting) {
      setStalled(false)
      return
    }
    // eslint-disable-next-line local/timer-in-view -- ZKM-1945
    const timer = setTimeout(() => setStalled(true), ms)
    return () => clearTimeout(timer)
  }, [waiting, ms])
  return waiting && stalled
}

/** The page's wallet request as a sheet sees it. */
export function useWalletPrompt() {
  const prompt = useSession().page.walletPrompt
  const open = useStore(prompt.request)
  return {
    ...prompt,
    /** A request is begun and not yet answered. */
    open: open !== undefined,
    openElsewhere: open?.abandoned ? prompt.openElsewhere() : undefined,
  }
}
