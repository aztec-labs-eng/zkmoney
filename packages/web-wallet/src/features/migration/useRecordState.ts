import { useMemo } from "react"
import { UNREAD } from "@obsidion/front-core"
import { useStore } from "@obsidion/front-core/react"
import type { AccountRecordState } from "@obsidion/sdk"
import { useSession } from "../../session/session"

/** How the account's L1 metadata record names it, once read; undefined before, on failure, or for a visitor. */
export function useRecordState(): AccountRecordState | undefined {
  const record = useSession().metadataRecordState
  const entry = useMemo(() => record?.(), [record])
  const state = useStore(entry ?? UNREAD)
  return state.status === "ready" ? state.value : undefined
}
