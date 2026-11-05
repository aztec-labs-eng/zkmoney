import { useEffect, useState } from "react"
import type { PageFacts } from "../../session/pageChain"
import type { RegistryTagResolution } from "@obsidion/front-core"
import { accountContacts } from "../../session/contacts"
import { useSession } from "../../session/session"
import { resolveTagViaRegistry } from "./registryResolution"

// eslint-disable-next-line no-restricted-syntax -- ZKM-1628
const resolutions = new Map<string, Promise<RegistryTagResolution | undefined>>()

/** Shares a read still running; each list visit reads again. A failed read gives undefined. */
export function resolve(page: PageFacts, tag: string): Promise<RegistryTagResolution | undefined> {
  let read = resolutions.get(tag)
  if (!read) {
    read = resolveTagViaRegistry(page, tag)
      .catch(() => undefined)
      .finally(() => resolutions.delete(tag))
    resolutions.set(tag, read)
  }
  return read
}

/**
 * The tags among `tags` still on a retired rollup. A contact carried over from one keeps its old
 * address until its tag resolves here; then the book takes the new one.
 */
export function useNotUpgradedTags(tags: readonly string[]): ReadonlySet<string> {
  const session = useSession()
  const [stale, setStale] = useState<ReadonlySet<string>>(new Set())
  const key = [...new Set(tags.map((t) => t.toLowerCase()))].sort().join("\n")
  // eslint-disable-next-line local/effect-hook -- ZKM-1806
  useEffect(() => {
    if (!key) return
    let live = true
    void Promise.all(
      key.split("\n").map(async (tag) => {
        const resolution = await resolve(session.page, tag)
        if (resolution?.status === "resolved") {
          await accountContacts(session)
            .updateL2Address(tag, resolution.l2Address)
            .catch(() => undefined)
        }
        return resolution?.status === "staleRollup" ? tag : undefined
      }),
    ).then((found) => live && setStale(new Set(found.filter((t) => t !== undefined))))
    return () => {
      live = false
    }
  }, [key, session])
  return stale
}
