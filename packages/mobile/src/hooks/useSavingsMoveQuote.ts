import type {
  EngineFailure,
  SavingsMoveAsk,
  SavingsMoveQuote,
} from "@obsidion/mobile-engine/protocol"
import { useCallback, useEffect, useState } from "react"
import type { EngineClient } from "../logic/engineClient/engineClient"
import { askKey, priceState } from "../logic/savings/savingsMove"

/** How long the form holds still before the page prices it, so a typed figure asks once. */
const SETTLE_MS = 250

/**
 * The page's price for `ask`, or its failure, once it replies for that ask. `last` is the last price
 * it gave for any ask, which the form shows while the next one is priced. `retry` asks again for the
 * same ask, and holds no price for it until the page replies, as after a price that changed.
 * `source` names what the price reads (`quoteSource`): a change asks again, and keeps the reply it
 * has until the new one comes. `fresh` says the page has replied for this `source` too, with no
 * newer price asked: the page runs a move at the price it last quoted, so only a fresh one can be
 * confirmed. `pricing` says the page is pricing this ask and `source` and hasn't replied yet. While
 * `held`, it asks nothing, so a confirmed move keeps the price its review showed.
 */
export function useSavingsMoveQuote(
  engine: EngineClient,
  ask: SavingsMoveAsk,
  source: string,
  held: boolean,
): {
  quote?: SavingsMoveQuote
  last?: SavingsMoveQuote
  failure?: EngineFailure
  fresh: boolean
  pricing: boolean
  retry(): void
} {
  const key = askKey(ask)
  const [reply, setReply] = useState<{
    key: string
    source: string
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
        setReply(r.ok ? { key, source, quote: r.value } : { key, source, failure: r.failure })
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
  return {
    quote: mine?.quote,
    last,
    failure: mine?.failure,
    ...priceState(reply, key, source, held),
    retry,
  }
}
