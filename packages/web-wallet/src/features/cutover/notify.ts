/**
 * "Notify me when ready": a browser notification once the page sees the run end or the window
 * close, while this tab is open. Nothing reaches a closed tab; the sticky's question 7 is whether
 * more than this ships on Monday.
 */
import { useCallback, useMemo, useState } from "react"

const supported = () => typeof Notification !== "undefined"

export function useNotifyWhenReady(): {
  armed: boolean
  arm: () => void
  fire: (title: string, body: string) => void
} {
  const [armed, setArmed] = useState(() => supported() && Notification.permission === "granted")
  const arm = useCallback(() => {
    if (!supported()) return
    if (Notification.permission === "granted") return setArmed(true)
    void Notification.requestPermission().then((p) => setArmed(p === "granted"))
  }, [])
  const fire = useCallback(
    (title: string, body: string) => {
      if (!armed || !supported()) return
      try {
        new Notification(title, { body })
      } catch {
        // Notifications need a service worker on some platforms: the page itself still shows it.
      }
    },
    [armed],
  )
  return useMemo(() => ({ armed, arm, fire }), [armed, arm, fire])
}
