import { memoryStore } from "@obsidion/front-core"
import { useSyncExternalStore } from "react"

export const notifySupported = () =>
  typeof Notification !== "undefined" && !/Android/i.test(navigator.userAgent)
// eslint-disable-next-line no-restricted-syntax -- ZKM-1625
const armed = memoryStore(false)

export const useNotifyArmed = () => useSyncExternalStore(armed.subscribe, armed.get)

// eslint-disable-next-line no-restricted-syntax -- ZKM-1625
let pending: { title: string; body: string } | undefined

export function armNotify(): void {
  if (!notifySupported()) return
  armed.set(true)
  if (Notification.permission === "granted") return
  void Notification.requestPermission().then((p) => {
    const notice = pending
    pending = undefined
    if (p !== "granted") return armed.set(false)
    if (notice) notifyIfArmed(notice.title, notice.body)
  })
}

export function notifyIfArmed(title: string, body: string): void {
  if (!armed.get() || !notifySupported()) return
  if (Notification.permission !== "granted") {
    pending = { title, body }
    return
  }
  armed.set(false)
  new Notification(title, { body })
}
