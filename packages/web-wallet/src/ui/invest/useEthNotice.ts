import { useStore } from "@obsidion/front-core/react"
import { savePrefs } from "../../platform/storage/deviceKeys"
import { useSession } from "../../session/session"
import { useAttention } from "../parts/AttentionProvider/AttentionProvider"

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
