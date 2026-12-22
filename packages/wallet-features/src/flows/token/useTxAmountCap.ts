import { UNREAD, type Page, type QueryEntry, type QueryState } from "@obsidion/front-core/headless"
import { useStore } from "@obsidion/front-core/react"
import type { Address } from "viem"
import type { OxideEnvTuple } from "@obsidion/core/types"
import { tableRowByToken } from "@obsidion/core/oxide"

type CapSession = { page: Pick<Page, "chain"> }

const valueOf = <T>(state: QueryState<T>) => (state.status === "ready" ? state.value : undefined)

export function useTxAmountCap(
  session: CapSession,
  deployment?: QueryEntry<Pick<OxideEnvTuple, "portal"> | null>,
): bigint | undefined {
  const { chain } = session.page
  const tuple = valueOf(useStore(deployment ?? UNREAD))
  const cap = deployment
    ? tuple
      ? chain.txAmountCap(tuple.portal as Address)
      : UNREAD
    : chain.currentTxAmountCap
  return valueOf(useStore(cap))
}

export function useRowTxAmountCap(
  session: CapSession,
  rowToken: string | undefined,
): bigint | undefined {
  const { chain } = session.page
  const table = valueOf(useStore(rowToken ? chain.deploymentTable : UNREAD))
  return table && rowToken ? tableRowByToken(table, rowToken.toLowerCase())?.txAmountCap : undefined
}
