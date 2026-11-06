import { useResource, type Resource } from "@obsidion/front-core"
import type { Address } from "viem"
import type { OxideEnvTuple } from "@obsidion/core/types"
import { useSession } from "../../session/session"

/**
 * A deployment's `TX_AMOUNT_CAP()`: `deployment`'s when given, else the active one's. Undefined until it is read; a
 * failed read, or a deployment that resolves to none, stays undefined.
 */
export function useTxAmountCap(
  deployment?: Resource<Pick<OxideEnvTuple, "portal"> | null>,
): bigint | undefined {
  const { chain } = useSession().page
  const tuple = useResource(deployment, true)
  const cap = deployment
    ? tuple && chain.txAmountCap(tuple.portal as Address)
    : chain.currentTxAmountCap
  return useResource(cap, true)
}

/**
 * The cap of the pinned table's row for `rowToken`. Undefined until the table is read, while no row is named, and
 * for a token the table has no row for.
 */
export function useRowTxAmountCap(rowToken: string | undefined): bigint | undefined {
  const { chain } = useSession().page
  return useResource(rowToken ? chain.rowTxAmountCap(rowToken) : null, true) ?? undefined
}
