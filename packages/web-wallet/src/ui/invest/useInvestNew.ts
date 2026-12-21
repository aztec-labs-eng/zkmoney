import { useStore } from "@obsidion/front-core/react"
import { useCallback } from "react"
import { savePrefs } from "../../platform/storage/deviceKeys"
import { useSession } from "../../session/session"

/**
 * The New marks that point people to ETH in Investments: the chips on its navigation entries and
 * Accounts row, and its Explore card. They show while the account is open and this device has not
 * opened Investments since, and `seen` takes them away.
 */
export function useInvestNew(open: boolean) {
  const { device, database } = useSession()
  const unseen = useStore(device, (s) => s.loaded && !s.investNewSeen)
  const seen = useCallback(() => savePrefs(database, { investNewSeen: "true" }), [database])
  return { shown: open && unseen, seen }
}
