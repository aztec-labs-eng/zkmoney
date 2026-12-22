import { useStore } from "@obsidion/front-core/react"
import { useCallback } from "react"
import { savePrefs } from "../../platform/storage/deviceKeys"
import { useSession } from "../../session/session"

export function useInvestNew(open: boolean) {
  const { device, database } = useSession()
  const unseen = useStore(device, (s) => s.loaded && !s.investNewSeen)
  const seen = useCallback(() => savePrefs(database, { investNewSeen: "true" }), [database])
  return { shown: open && unseen, seen }
}
