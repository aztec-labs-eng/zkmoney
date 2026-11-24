import { useEffect, useState } from "react"
import { notUpgradedTags } from "./notUpgradedTags"

/**
 * The tags among `tags` still on a retired rollup. A contact carried over from one keeps its old
 * address until its tag resolves here; then the book takes the new one.
 */
export function useNotUpgradedTags(
  session: Parameters<typeof notUpgradedTags>[0],
  tags: readonly string[],
): ReadonlySet<string> {
  const [stale, setStale] = useState<ReadonlySet<string>>(new Set())
  const key = [...new Set(tags.map((t) => t.toLowerCase()))].sort().join("\n")
  // eslint-disable-next-line local/effect-hook -- ZKM-1943
  useEffect(() => {
    if (!key) return
    let live = true
    void notUpgradedTags(session, key.split("\n")).then((found) => live && setStale(new Set(found)))
    return () => {
      live = false
    }
  }, [key, session])
  return stale
}
