import { useMemo } from "react"
import { UNREAD } from "@zkmoney/front-core/headless"
import { useStore } from "@zkmoney/front-core/react"
import type { AccountRecordState } from "@zkmoney/sdk"
import type { metadataRecordStates } from "./metadataRecord"

/** How the account's L1 metadata record names it, once read; undefined before, on failure, or for a visitor. */
export function useRecordState(session: {
  metadataRecordState?: ReturnType<typeof metadataRecordStates> | null
}): AccountRecordState | undefined {
  const record = session.metadataRecordState
  const entry = useMemo(() => record?.(), [record])
  const state = useStore(entry ?? UNREAD)
  return state.status === "ready" ? state.value : undefined
}
