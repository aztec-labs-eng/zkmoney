import { useEffect, useReducer } from "react"

/** Redraws each second while `on`, for what shows how long something has run. */
export function useTick(on: boolean) {
  const [, tick] = useReducer((n: number) => n + 1, 0)
  useEffect(() => {
    if (!on) return
    const timer = setInterval(tick, 1000)
    return () => clearInterval(timer)
  }, [on])
}
