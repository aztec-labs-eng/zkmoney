// Client side of web push: the notifications modal's Enable button runs this. "enabled" is
// reported only after the whole chain lands (permission, service worker, PushManager
// subscription, upload to the backend). Only dev-tools builds accept the bare permission as the
// floor (front-end-only dev has no backend to subscribe against); everywhere else a missing
// VAPID key or a failed upload reports "unavailable" so the UI never shows a false "Enabled".

import { DEV_TOOLS_ENABLED } from "./mocks"
import { sitePath } from "../lib/sitePath"

/** True when this browsing context can possibly deliver web push. False in iOS browser tabs
 * (WebKit exposes Notification/PushManager only to Home Screen web apps) and legacy browsers,
 * where prompting is pointless: the request auto-denies without the user ever seeing it. */
export function isWebPushSupported(): boolean {
  return "Notification" in window && "serviceWorker" in navigator && "PushManager" in window
}

function urlBase64ToUint8Array(base64: string): Uint8Array<ArrayBuffer> {
  const padding = "=".repeat((4 - (base64.length % 4)) % 4)
  const raw = atob((base64 + padding).replace(/-/g, "+").replace(/_/g, "/"))
  const bytes = new Uint8Array(raw.length)
  for (let i = 0; i < raw.length; i++) bytes[i] = raw.charCodeAt(i)
  return bytes
}

async function fetchVapidPublicKey(): Promise<string | null> {
  try {
    const res = await fetch(sitePath("/api/push/public-key"), {
      headers: { accept: "application/json" },
    })
    if (!res.ok) return null
    const { publicKey } = (await res.json()) as { publicKey?: string }
    return publicKey || null
  } catch {
    return null
  }
}

export type PushEnableResult =
  /** The subscription reached the backend (dev-tools builds: the bare permission floor). */
  | "enabled"
  /** The user blocked notifications; the browser will not re-prompt. */
  | "denied"
  /** The permission prompt was dismissed; a retry re-prompts. */
  | "dismissed"
  /** Permission is granted but no subscription landed (no VAPID key, subscribe or upload
   * failure); retryable, and the permission prompt will not reappear. */
  | "unavailable"

let lastFailure: unknown = null

/** What broke the last enableWebPush run — the flow itself swallows errors to stay retryable,
 * so the error-report path reads it here. */
export function lastPushFailure(): unknown {
  return lastFailure
}

/** Full subscribe flow. "enabled" strictly means the backend holds the subscription; anything
 * short of that stays retryable so the UI cannot show an "Enabled" that delivers nothing. */
export async function enableWebPush(): Promise<PushEnableResult> {
  if (!isWebPushSupported()) return "unavailable"
  // Fetched before prompting so the one un-repeatable step (the permission prompt) is never
  // wasted on a session that could have known the backend key was reachable.
  const publicKey = await fetchVapidPublicKey()

  const permission = await Notification.requestPermission()
  if (permission === "denied") return "denied"
  if (permission !== "granted") return "dismissed"
  if (!publicKey) {
    lastFailure = new Error("VAPID public key unavailable")
    return DEV_TOOLS_ENABLED ? "enabled" : "unavailable"
  }

  try {
    // Under the campaign's path, so the worker's scope is the campaign and never the wallet.
    const registration = await navigator.serviceWorker.register(sitePath("/push-sw.js"))
    await navigator.serviceWorker.ready
    const subscription = await registration.pushManager.subscribe({
      userVisibleOnly: true,
      applicationServerKey: urlBase64ToUint8Array(publicKey),
    })
    const save = await fetch(sitePath("/api/push/subscriptions"), {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(subscription.toJSON()),
    })
    if (!save.ok) throw new Error(`saving subscription failed: ${save.status}`)
    return "enabled"
  } catch (err) {
    lastFailure = err
    return "unavailable"
  }
}
