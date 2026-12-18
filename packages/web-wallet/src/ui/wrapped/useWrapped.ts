import { useStore } from "@obsidion/front-core/react"
import { useState } from "react"
import { selectWrappedShown } from "@obsidion/wallet-features/wrapped/wrapped"
import { WRAPPED_ENABLED, wrapped2026 } from "./wrapped2026"
import { useAnalytics } from "../../lib/analytics"
import { savePrefs } from "../../platform/storage/deviceKeys"
import { useSession } from "../../session/session"
import { useAttention } from "../parts/AttentionProvider/AttentionProvider"

/**
 * The 2026 Wrapped pill on Accounts and the player it opens. It waits for this device's saved
 * dismissal, and gives way to the keep-open notice. The player outlives the pill, so a notice that
 * starts mid-video does not close it.
 */
export function useWrapped(onAccounts: boolean) {
  const { device, database, page } = useSession()
  const { noticeShown } = useAttention()
  const analytics = useAnalytics()
  const dismissed = useStore(device, (s) => !s.loaded || s.wrappedDismissed)
  const [watching, setWatching] = useState(false)
  const [shimmered, setShimmered] = useState(false)
  const shown = useStore(
    page.wallClock,
    (now) =>
      onAccounts &&
      WRAPPED_ENABLED &&
      selectWrappedShown(wrapped2026, { now, dismissed, noticeShown }),
  )
  return {
    campaign: wrapped2026,
    shown,
    /** Whether the pill sweeps its light: once a page load. */
    shimmer: !shimmered,
    shimmered: () => setShimmered(true),
    watching,
    watch: () => {
      analytics.fireEvent("wrapped_opened")
      setWatching(true)
    },
    close: () => setWatching(false),
    dismiss: () => {
      analytics.fireEvent("wrapped_dismissed")
      savePrefs(database, { wrappedDismissed: "true" })
    },
  }
}
