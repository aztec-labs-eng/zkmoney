import { useEffect, useRef, useState } from "react"

export interface ScreenFlow {
  start(signal: AbortSignal): void
}

export function useScreenFlow<I, F extends ScreenFlow>(inputs: I, open: (latest: () => I) => F): F {
  const latest = useRef(inputs)
  latest.current = inputs
  const [flow] = useState(() => open(() => latest.current))
  useEffect(() => {
    const ended = new AbortController()
    flow.start(ended.signal)
    return () => ended.abort()
  }, [flow])
  return flow
}

export function openedFlow(fire: () => void): ScreenFlow {
  let opened = false
  return {
    start() {
      if (opened) return
      opened = true
      fire()
    },
  }
}

export function useOpened(fire: () => void): void {
  useScreenFlow(fire, (latest) => openedFlow(() => latest()()))
}

export function Opened({ fire }: { fire: () => void }): null {
  useOpened(fire)
  return null
}
