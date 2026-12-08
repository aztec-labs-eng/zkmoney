import type {
  EngineFailure,
  WithdrawArrival,
  WithdrawArrivalAsk,
} from "@obsidion/mobile-engine/protocol"
import { useEffect, useState } from "react"
import type { EngineClient } from "../logic/engineClient/engineClient"

/** How often a shown price is read again: the web's swap quotes refresh as often. */
export const ARRIVAL_REFRESH_MS = 30_000

/**
 * What a swapped withdrawal delivers for `ask`, read again every {@link ARRIVAL_REFRESH_MS}, or the
 * read's failure. A reply shows only for the ask it answered; a refresh keeps the last one meanwhile.
 */
export function useWithdrawArrival(
  engine: EngineClient,
  ask: WithdrawArrivalAsk | undefined,
): { arrival?: WithdrawArrival; failure?: EngineFailure; retry(): void } {
  const key = ask && JSON.stringify(ask)
  const [reply, setReply] = useState<{
    key: string
    arrival?: WithdrawArrival
    failure?: EngineFailure
  }>()
  const [attempt, setAttempt] = useState(0)
  useEffect(() => {
    if (!ask || !key) return
    let current = true
    const read = () =>
      void engine.request("quoteWithdrawalArrival", ask).then((r) => {
        if (current) setReply(r.ok ? { key, arrival: r.value } : { key, failure: r.failure })
      })
    read()
    const timer = setInterval(read, ARRIVAL_REFRESH_MS)
    return () => {
      current = false
      clearInterval(timer)
    }
    // `key` stands for `ask`, which a render builds afresh.
  }, [engine, key, attempt])
  const mine = reply?.key === key ? reply : undefined
  return {
    arrival: mine?.arrival,
    failure: mine?.failure,
    retry: () => {
      setReply(undefined)
      setAttempt((n) => n + 1)
    },
  }
}
