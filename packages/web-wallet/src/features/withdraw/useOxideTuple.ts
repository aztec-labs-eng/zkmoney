import { readyValue } from "@obsidion/front-core"
import { useEffect, useState } from "react"
import type { OxideEnvTuple } from "@obsidion/core/types"
import { useSession } from "../../session/session"

/** The manifest tuple: `undefined` while pending or disabled, `null` when it cannot be read. */
export function useOxideTuple(enabled = true): OxideEnvTuple | null | undefined {
  const { chain } = useSession().page
  const [tuple, set] = useState<OxideEnvTuple | null>()
  // eslint-disable-next-line local/effect-hook -- ZKM-1806
  useEffect(() => {
    // eslint-disable-next-line local/legacy-read -- ZKM-1914
    if (enabled) void readyValue(chain.oxideTuple).then(set, () => set(null))
  }, [enabled, chain])
  return tuple
}
