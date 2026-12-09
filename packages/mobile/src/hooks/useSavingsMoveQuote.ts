import type {
  EngineFailure,
  SavingsMoveAsk,
  SavingsMoveQuote,
} from "@obsidion/mobile-engine/protocol"
import { useCallback, useEffect, useState } from "react"
import type { EngineClient } from "../logic/engineClient/engineClient"

/** How long the form holds still before the page prices it, so a typed figure asks once. */
const SETTLE_MS = 250

/**
 * The page's price for `ask`, or its failure, once it replies for that ask. `last` is the last price
 * it gave for any ask, which the form shows while the next one is priced. `retry` asks again for the
 * same ask, and holds no price for it until the page replies, as after a price that changed.
 * `source` names what the price reads (`quoteSource`): a change asks again, and keeps the reply it
 * has until the new one comes. While `held`, it asks nothing: the page runs a confirmed move at the
 * price it last quoted, which must stay the one the review showed.
 */
export function useSavingsMoveQuote(
  engine: EngineClient,
  ask: SavingsMoveAsk,
  source: string,
  held: boolean,
): { quote?: SavingsMoveQuote; last?: SavingsMoveQuote; failure?: EngineFailure; retry(): void } {
  const key = JSON.stringify(ask)
  const [reply, setReply] = useState<{
    key: string
    quote?: SavingsMoveQuote
    failure?: EngineFailure
  }>()
  const [last, setLast] = useState<SavingsMoveQuote>()
  const [attempt, setAttempt] = useState(0)
  useEffect(() => {
    if (held) return
    let current = true
    const timer = setTimeout(() => {
      void engine.request("quoteSavingsMove", JSON.parse(key) as SavingsMoveAsk).then((r) => {
        if (!current) return
        setReply(r.ok ? { key, quote: r.value } : { key, failure: r.failure })
        if (r.ok) setLast(r.value)
      })
    }, SETTLE_MS)
    return () => {
      current = false
      clearTimeout(timer)
    }
  }, [engine, key, attempt, source, held])
  const retry = useCallback(() => {
    setReply(undefined)
    setAttempt((n) => n + 1)
  }, [])
  const mine = reply?.key === key ? reply : undefined
  return { quote: mine?.quote, last, failure: mine?.failure, retry }
}
