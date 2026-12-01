import type { EngineFailure, WithdrawQuote } from "@obsidion/mobile-engine/protocol"
import { useEffect, useState } from "react"
import type { EngineClient } from "../logic/engineClient/engineClient"

/** The page's quote for a withdrawal to `address`, or its failure, once it replies for that address. */
export function useWithdrawQuote(
  engine: EngineClient,
  address: string | undefined,
): { quote?: WithdrawQuote; failure?: EngineFailure; retry(): void } {
  const [reply, setReply] = useState<{
    address: string
    quote?: WithdrawQuote
    failure?: EngineFailure
  }>()
  const [attempt, setAttempt] = useState(0)
  useEffect(() => {
    if (!address) return
    let current = true
    void engine.request("quoteWithdrawal", { address }).then((r) => {
      if (current) setReply(r.ok ? { address, quote: r.value } : { address, failure: r.failure })
    })
    return () => {
      current = false
    }
  }, [engine, address, attempt])
  const mine = reply?.address === address ? reply : undefined
  return {
    quote: mine?.quote,
    failure: mine?.failure,
    retry: () => {
      setReply(undefined)
      setAttempt((n) => n + 1)
    },
  }
}
