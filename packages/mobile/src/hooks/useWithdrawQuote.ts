import type { EngineFailure, WithdrawQuote, WithdrawTo } from "@obsidion/mobile-engine/protocol"
import { useEffect, useState } from "react"
import type { EngineClient } from "../logic/engineClient/engineClient"

/** How long typing rests before an amount is priced. */
const PRICE_PAUSE_MS = 400

/**
 * The page's quote for a withdrawal `to`, or its failure, once it replies for that ask. Another
 * chain's is priced for its amount, once typing rests.
 */
export function useWithdrawQuote(
  engine: EngineClient,
  to: (WithdrawTo & { amount?: string }) | undefined,
): { quote?: WithdrawQuote; failure?: EngineFailure; retry(): void } {
  const key = to && JSON.stringify(to)
  const [reply, setReply] = useState<{
    key: string
    quote?: WithdrawQuote
    failure?: EngineFailure
  }>()
  const [attempt, setAttempt] = useState(0)
  useEffect(() => {
    if (!key) return
    let current = true
    const asked = JSON.parse(key) as WithdrawTo & { amount?: string }
    const timer = setTimeout(
      () =>
        void engine.request("quoteWithdrawal", asked).then((r) => {
          if (current) setReply(r.ok ? { key, quote: r.value } : { key, failure: r.failure })
        }),
      asked.amount ? PRICE_PAUSE_MS : 0,
    )
    return () => {
      current = false
      clearTimeout(timer)
    }
  }, [engine, key, attempt])
  const mine = reply?.key === key ? reply : undefined
  return {
    quote: mine?.quote,
    failure: mine?.failure,
    retry: () => {
      setReply(undefined)
      setAttempt((n) => n + 1)
    },
  }
}
