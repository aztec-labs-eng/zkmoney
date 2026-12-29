import type { EngineFailure, EngineMethod, EngineRequests } from "@obsidion/mobile-engine/protocol"
import { useEffect, useState } from "react"
import type { EngineClient } from "../logic/engineClient/engineClient"

/**
 * The page's reply to a read, or its failure, shown only for the params it answered; none while
 * `params` is absent. With `refreshMs`, it asks again that long after each reply lands, so a late
 * reply never covers a newer one, and a refresh keeps the last reply meanwhile. With `delayMs`,
 * each new ask waits that long before reading, so rapid typing sends only the settled ask.
 */
export function useEngineReply<M extends EngineMethod>(
  engine: EngineClient,
  method: M,
  params: EngineRequests[M]["params"] | undefined,
  refreshMs?: number,
  delayMs?: number,
): { value?: EngineRequests[M]["result"]; failure?: EngineFailure; retry(): void } {
  const key = params === undefined ? undefined : JSON.stringify(params)
  const [reply, setReply] = useState<{
    key: string
    value?: EngineRequests[M]["result"]
    failure?: EngineFailure
  }>()
  const [attempt, setAttempt] = useState(0)
  useEffect(() => {
    if (params === undefined || key === undefined) return
    let current = true
    let timer: ReturnType<typeof setTimeout> | undefined
    const read = () =>
      void engine.request(method, params).then((r) => {
        if (!current) return
        setReply(r.ok ? { key, value: r.value } : { key, failure: r.failure })
        if (refreshMs !== undefined) timer = setTimeout(read, refreshMs)
      })
    if (delayMs) timer = setTimeout(read, delayMs)
    else read()
    return () => {
      current = false
      clearTimeout(timer)
    }
    // `key` stands for `params`, which a render builds afresh.
  }, [engine, method, key, refreshMs, delayMs, attempt])
  const mine = reply?.key === key ? reply : undefined
  return {
    value: mine?.value,
    failure: mine?.failure,
    retry: () => {
      setReply(undefined)
      setAttempt((n) => n + 1)
    },
  }
}
