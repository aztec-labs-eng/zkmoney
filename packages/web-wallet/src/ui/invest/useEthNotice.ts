import { useStore } from "@obsidion/front-core/react"
import { savePrefs } from "../../platform/storage/deviceKeys"
import { useSession } from "../../session/session"
import { useAttention } from "../parts/AttentionProvider/AttentionProvider"

/**
 * Whether Accounts shows the pill that says ETH is in Investments: Investments is open, this device
 * has neither opened it nor dismissed the pill, and nothing else holds the place, neither the 2026
 * Wrapped pill nor a keep-open notice.
 */
export function useEthNotice({
  onAccounts,
  investIsOpen,
  wrappedShown,
}: {
  onAccounts: boolean
  investIsOpen: boolean
  wrappedShown: boolean
}) {
  const { device, database } = useSession()
  const { noticeShown } = useAttention()
  const waiting = useStore(device, (s) => s.loaded && !s.investNewSeen && !s.ethNoticeDismissed)
  return {
    shown: onAccounts && investIsOpen && !wrappedShown && !noticeShown && waiting,
    dismiss: () => savePrefs(database, { ethNoticeDismissed: "true" }),
  }
}
