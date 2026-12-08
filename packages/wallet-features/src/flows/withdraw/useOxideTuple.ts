import { UNREAD, type Page, type Session } from "@zkmoney/front-core/headless"
import { useStore } from "@zkmoney/front-core/react"
import type { OxideEnvTuple } from "@zkmoney/core/types"

/** The manifest tuple: `undefined` while pending or disabled, `null` when it cannot be read. */
export function useOxideTuple(
  { page }: Pick<Session, "page"> & { page: Pick<Page, "chain"> },
  enabled = true,
): OxideEnvTuple | null | undefined {
  const { chain } = page
  const state = useStore(enabled ? chain.oxideTuple : UNREAD)
  return state.status === "ready" ? state.value : state.status === "failed" ? null : undefined
}
