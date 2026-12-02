import { useState } from "react"
import { memoryStore, type ReadonlyStore } from "@obsidion/front-core/headless"
import { useStore } from "@obsidion/front-core/react"

/** Reads `store`, or `fallback` while there is none, so a view never picks a store conditionally. */
export function useOptionalStore<T>(store: ReadonlyStore<T> | undefined, fallback: T): T {
  const [none] = useState(() => memoryStore(fallback).readonly)
  return useStore(store ?? none)
}
