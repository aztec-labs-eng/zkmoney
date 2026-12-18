import type { EngineFailure, EngineMethod, EngineRequests } from "@obsidion/mobile-engine/protocol"
import { useCallback, useEffect, useRef, useState } from "react"
import type { EngineClient } from "../logic/engineClient/engineClient"

/**
 * The page's reply to a read, or its failure, shown only for the params it answered; none while
 * `params` is absent. With `refreshMs`, it asks again that long after each reply lands, so a late
 * reply never covers a newer one, and a refresh keeps the last reply meanwhile. With `delayMs`, new
 * params ask only once they held still that long, so a typed figure asks once. The first read and
 * a retry ask at once.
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
  /** The params last asked for, so only a change of them waits `delayMs`. */
  const asked = useRef<string | undefined>(undefined)
  useEffect(() => {
    if (params === undefined || key === undefined) return
    let current = true
    let timer: ReturnType<typeof setTimeout> | undefined
    const read = () => {
      asked.current = key
      void engine.request(method, params).then((r) => {
        if (!current) return
        setReply(r.ok ? { key, value: r.value } : { key, failure: r.failure })
        if (refreshMs !== undefined) timer = setTimeout(read, refreshMs)
      })
    }
    if (delayMs && asked.current !== undefined && asked.current !== key)
      timer = setTimeout(read, delayMs)
    else read()
    return () => {
      current = false
      clearTimeout(timer)
    }
    // `key` stands for `params`, which a render builds afresh.
  }, [engine, method, key, refreshMs, delayMs, attempt])
  const retry = useCallback(() => {
    setReply(undefined)
    setAttempt((n) => n + 1)
  }, [])
  const mine = reply?.key === key ? reply : undefined
  return { value: mine?.value, failure: mine?.failure, retry }
}
