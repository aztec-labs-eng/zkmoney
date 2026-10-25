/**
 * "Notify me when ready": a browser notification when a run this page watches ends. It reaches an
 * open tab only.
 */
import { useSyncExternalStore } from "react"
import { createExternalState } from "../../lib/externalState"

const supported = () => typeof Notification !== "undefined"
const armed = createExternalState(false)

/** The user asked to be notified. */
export const useNotifyArmed = () => useSyncExternalStore(armed.subscribe, armed.get)

/** Asks for the browser's permission, and arms the notice once it is given. */
export function armNotify(): void {
  if (!supported()) return
  if (Notification.permission === "granted") return armed.set(true)
  void Notification.requestPermission().then((p) => armed.set(p === "granted"))
}

/** Shows the notice once, if the user asked for it. */
export function notifyIfArmed(title: string, body: string): void {
  if (!armed.get() || !supported()) return
  armed.set(false)
  try {
    new Notification(title, { body })
  } catch {
    // Some platforms show notifications only through a service worker.
  }
}
