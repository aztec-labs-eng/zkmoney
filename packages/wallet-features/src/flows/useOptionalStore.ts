import { useState } from "react"
import { memoryStore, type ReadonlyStore } from "@obsidion/front-core/headless"
import { useStore } from "@obsidion/front-core/react"

export function useOptionalStore<T>(store: ReadonlyStore<T> | undefined, fallback: T): T {
  const [none] = useState(() => memoryStore(fallback).readonly)
  return useStore(store ?? none)
}
