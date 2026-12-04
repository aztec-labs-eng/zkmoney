/** The page's wallet request as a sheet renders it: the stall that offers a way back, and the refusal. */
import { useState } from "react"
import { memoryStore, WALLET_PROMPT_STALL_MS } from "@obsidion/front-core"
import { useStore } from "@obsidion/front-core/react"
import { useSession } from "./session"

/** Read while nothing waits, so the page's clock ticks only during a wait. */
const NO_CLOCK = memoryStore(0).readonly

/**
 * True once `waiting` has held without a break for longer than WALLET_PROMPT_STALL_MS on the page's
 * clock, which says so 30 to 31 s into the wait. The wait's first tick is kept until it ends.
 */
export function useWalletPromptStall(waiting: boolean): boolean {
  const { page } = useSession()
  const tick = useStore(waiting ? page.seconds : NO_CLOCK)
  const [since, setSince] = useState<number>()
  if (!waiting && since !== undefined) setSince(undefined)
  if (waiting && since === undefined) setSince(tick)
  return waiting && since !== undefined && tick - since > WALLET_PROMPT_STALL_MS
}

/** The page's wallet request as a sheet sees it. */
export function useWalletPrompt() {
  const prompt = useSession().page.walletPrompt
  const open = useStore(prompt.request)
  return {
    ...prompt,
    /** A request is begun and not yet answered. */
    open: open !== undefined,
    /** The wallet holds a request the sheet stopped waiting on, so a new one is refused. */
    openElsewhere: open?.abandoned === true,
  }
}
