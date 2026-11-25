import { UNREAD, type Page, type Session } from "@obsidion/front-core/headless"
import { useStore } from "@obsidion/front-core/react"
import type { OxideEnvTuple } from "@obsidion/core/types"

/** The manifest tuple: `undefined` while pending or disabled, `null` when it cannot be read. */
export function useOxideTuple(
  { page }: Pick<Session, "page"> & { page: Pick<Page, "chain"> },
  enabled = true,
): OxideEnvTuple | null | undefined {
  const { chain } = page
  const state = useStore(enabled ? chain.oxideTuple : UNREAD)
  return state.status === "ready" ? state.value : state.status === "failed" ? null : undefined
}
