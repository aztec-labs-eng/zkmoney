import { useEffect, useState } from "react"
import type { OxideEnvTuple } from "@obsidion/core/types"
import { getConfig } from "../../config/env"
import { getCachedOxideTuple, getOxideTuple } from "../../config/oxideTuple"

/** The manifest tuple: `undefined` while pending or disabled, `null` when it cannot be read. */
export function useOxideTuple(enabled = true): OxideEnvTuple | null | undefined {
  const config = getConfig()
  const key = enabled ? `${config.oxideProfile.manifestUrl}|${config.oxideProfile.portal}` : ""
  const [loaded, set] = useState<{ key: string; tuple: OxideEnvTuple | null }>()
  useEffect(() => {
    if (!enabled) return
    let active = true
    const settle = (tuple: OxideEnvTuple | null) => {
      if (active) set({ key, tuple })
    }
    // Async, so a synchronous throw from the read also lands as `null`.
    void (async () => getOxideTuple(config))().then(settle, () => settle(null))
    return () => {
      active = false
    }
  }, [enabled, key])
  return enabled ? getCachedOxideTuple(config) ?? (loaded?.key === key ? loaded.tuple : undefined) : undefined
}
