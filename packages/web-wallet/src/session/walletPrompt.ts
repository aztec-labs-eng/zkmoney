import { useState } from "react"
import { memoryStore, WALLET_PROMPT_STALL_MS } from "@obsidion/front-core"
import { useStore } from "@obsidion/front-core/react"
import { useSession } from "./session"

const NO_CLOCK = memoryStore(0).readonly

export function useWalletPromptStall(waiting: boolean): boolean {
  const { page } = useSession()
  const tick = useStore(waiting ? page.seconds : NO_CLOCK)
  const [since, setSince] = useState<number>()
  if (!waiting && since !== undefined) setSince(undefined)
  if (waiting && since === undefined) setSince(tick)
  return waiting && since !== undefined && tick - since > WALLET_PROMPT_STALL_MS
}

export function useWalletPrompt() {
  const prompt = useSession().page.walletPrompt
  const open = useStore(prompt.request)
  return {
    ...prompt,
    open: open !== undefined,
    openElsewhere: open?.abandoned === true,
  }
}
