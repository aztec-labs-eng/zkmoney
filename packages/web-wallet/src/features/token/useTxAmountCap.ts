import { useEffect, useState } from "react"
import { bestEffort } from "@obsidion/core/errors"
import type { Address } from "viem"
import type { OxideEnvTuple } from "@obsidion/core/types"
import { tableRowByToken } from "@obsidion/core/oxide"
import { getConfig } from "../../config/env"
import { getDeploymentTable, l1PublicClient } from "../../config/oxideTuple"
import { currentTxAmountCap, txAmountCap } from "./oxideToken"

/**
 * A deployment's `TX_AMOUNT_CAP()`: `deployment`'s when given, else the active one's. Undefined until it is read; a
 * failed read, or a deployment that resolves to none, stays undefined. Pass a stable `deployment`.
 */
export function useTxAmountCap(
  deployment?: () => Promise<Pick<OxideEnvTuple, "portal"> | undefined>,
): bigint | undefined {
  const [cap, setCap] = useState<bigint>()
  // eslint-disable-next-line local/effect-hook -- ZKM-1806
  useEffect(() => {
    let live = true
    const read = deployment
      ? deployment().then((tuple) =>
          // eslint-disable-next-line local/page-singleton -- ZKM-1778
          tuple ? txAmountCap(l1PublicClient(getConfig()), tuple.portal as Address) : undefined,
        )
      : currentTxAmountCap() // eslint-disable-line local/page-singleton -- ZKM-1778
    void bestEffort(
      "unknown",
      read.then((value) => live && setCap(value)),
    )
    return () => {
      live = false
    }
  }, [deployment])
  return cap
}

/**
 * The cap of the pinned table's row for `rowToken`. Undefined until the table is read, while no row is named, and
 * for a token the table has no row for.
 */
export function useRowTxAmountCap(rowToken: string | undefined): bigint | undefined {
  const [cap, setCap] = useState<{ token: string; cap?: bigint }>()
  const token = rowToken?.toLowerCase()
  // eslint-disable-next-line local/effect-hook -- ZKM-1806
  useEffect(() => {
    if (!token) return
    let live = true
    void bestEffort(
      "unknown",
      Promise.resolve()
        .then(() => getDeploymentTable(getConfig())) // eslint-disable-line local/page-singleton -- ZKM-1778
        .then(
          (table) => live && setCap({ token, cap: tableRowByToken(table, token)?.txAmountCap }),
        ),
    )
    return () => {
      live = false
    }
  }, [token])
  return cap?.token === token ? cap?.cap : undefined
}
