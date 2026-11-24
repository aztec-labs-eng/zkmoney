import { useEffect, useState } from "react"
import { useSession } from "@obsidion/front-core/react"
import { notUpgradedTags } from "@obsidion/wallet-features/flows/contacts/notUpgradedTags"

/**
 * The tags among `tags` still on a retired rollup. A contact carried over from one keeps its old
 * address until its tag resolves here; then the book takes the new one.
 */
export function useNotUpgradedTags(tags: readonly string[]): ReadonlySet<string> {
  const session = useSession()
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
