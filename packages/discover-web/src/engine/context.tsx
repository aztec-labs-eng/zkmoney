import { createContext, useContext, useEffect, useState, type ReactNode } from "react"
import { ScrollEngine, type ScrollState } from "./ScrollEngine"

const EngineContext = createContext<ScrollEngine | null>(null)

export function EngineProvider({
  engine,
  children,
}: {
  engine: ScrollEngine
  children: ReactNode
}) {
  return <EngineContext.Provider value={engine}>{children}</EngineContext.Provider>
}

export function useEngine(): ScrollEngine {
  const engine = useContext(EngineContext)
  if (!engine) throw new Error("useEngine outside EngineProvider")
  return engine
}

/** Re-renders only when the current chapter index changes (nav, aria state). */
export function useCurrentChapter(): number {
  const engine = useEngine()
  const [index, setIndex] = useState(() => engine.getState().position.index)
  useEffect(() => {
    return engine.subscribe((s: ScrollState) => {
      setIndex((prev) => (prev === s.position.index ? prev : s.position.index))
    })
  }, [engine])
  return index
}
