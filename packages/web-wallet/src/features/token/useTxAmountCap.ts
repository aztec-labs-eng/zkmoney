import { readyValue, type Resource } from "@obsidion/front-core"
import { useEffect, useState } from "react"
import { bestEffort } from "@obsidion/core/errors"
import type { Address } from "viem"
import type { OxideEnvTuple } from "@obsidion/core/types"
import { tableRowByToken } from "@obsidion/core/oxide"
import { useSession } from "../../session/session"

/**
 * A deployment's `TX_AMOUNT_CAP()`: `deployment`'s when given, else the active one's. Undefined until it is read; a
 * failed read, or a deployment that resolves to none, stays undefined. Pass a stable `deployment`.
 */
export function useTxAmountCap(
  deployment?: Resource<Pick<OxideEnvTuple, "portal"> | null>,
): bigint | undefined {
  const { chain } = useSession().page
  const [cap, setCap] = useState<bigint>()
  // eslint-disable-next-line local/effect-hook -- ZKM-1806
  useEffect(() => {
    let live = true
    const read = deployment
      ? // eslint-disable-next-line local/legacy-read -- ZKM-1914
        readyValue(deployment).then((tuple) =>
          // eslint-disable-next-line local/legacy-read -- ZKM-1914
          tuple ? readyValue(chain.txAmountCap(tuple.portal as Address)) : undefined,
        )
      : // eslint-disable-next-line local/legacy-read -- ZKM-1914
        readyValue(chain.currentTxAmountCap)
    void bestEffort(
      "unknown",
      read.then((value) => live && setCap(value)),
    )
    return () => {
      live = false
    }
  }, [deployment, chain])
  return cap
}

/**
 * The cap of the pinned table's row for `rowToken`. Undefined until the table is read, while no row is named, and
 * for a token the table has no row for.
 */
export function useRowTxAmountCap(rowToken: string | undefined): bigint | undefined {
  const { chain } = useSession().page
  const [cap, setCap] = useState<{ token: string; cap?: bigint }>()
  const token = rowToken?.toLowerCase()
  // eslint-disable-next-line local/effect-hook -- ZKM-1806
  useEffect(() => {
    if (!token) return
    let live = true
    void bestEffort(
      "unknown",
      Promise.resolve()
        // eslint-disable-next-line local/legacy-read -- ZKM-1914
        .then(() => readyValue(chain.deploymentTable))
        .then(
          (table) => live && setCap({ token, cap: tableRowByToken(table, token)?.txAmountCap }),
        ),
    )
    return () => {
      live = false
    }
  }, [token, chain])
  return cap?.token === token ? cap?.cap : undefined
}
