import { useEffect, useState } from "react"
import type { PublishedPotKey } from "@obsidion/front-core"
import { publishedPotKeys } from "./registryResolution"

/** The published pot keys of `tags`, read again whenever the set changes. */
export function usePublishedPotKeys(tags: string[]): {
  keys: Record<string, PublishedPotKey>
  pending: boolean
} {
  const wanted = [...new Set(tags)].sort().join(",")
  const [state, setState] = useState<{ for: string; keys: Record<string, PublishedPotKey> }>({
    for: "",
    keys: {},
  })
  useEffect(() => {
    if (!wanted) return
    let live = true
    void publishedPotKeys(wanted.split(",")).then((keys) => {
      if (live) setState({ for: wanted, keys })
    })
    return () => {
      live = false
    }
  }, [wanted])
  if (!wanted) return { keys: {}, pending: false }
  // A key found for an earlier set still holds for its tag, so it stays up while the new set loads.
  return { keys: state.keys, pending: state.for !== wanted }
}
