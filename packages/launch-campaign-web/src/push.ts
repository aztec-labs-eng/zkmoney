// Client side of web push: the notifications modal's Enable button runs this. "granted" is
// reported only after the whole chain lands (permission, service worker, PushManager
// subscription, upload to the backend); when the backend has no VAPID key configured the flow
// degrades to the bare permission prompt so front-end-only dev still behaves.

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
    const res = await fetch("/api/push/public-key", { headers: { accept: "application/json" } })
    if (!res.ok) return null
    const { publicKey } = (await res.json()) as { publicKey?: string }
    return publicKey || null
  } catch {
    return null
  }
}

/**
 * Full subscribe flow. Resolves to the effective permission state; "granted" means the
 * subscription reached the backend (or push is unconfigured/unsupported and the plain permission
 * was granted, the graceful floor).
 */
export async function enableWebPush(): Promise<NotificationPermission> {
  if (!("Notification" in window)) return "denied"
  const supported = "serviceWorker" in navigator && "PushManager" in window
  const publicKey = supported ? await fetchVapidPublicKey() : null

  const permission = await Notification.requestPermission()
  if (permission !== "granted" || !supported || !publicKey) return permission

  try {
    const registration = await navigator.serviceWorker.register("/push-sw.js")
    await navigator.serviceWorker.ready
    const subscription = await registration.pushManager.subscribe({
      userVisibleOnly: true,
      applicationServerKey: urlBase64ToUint8Array(publicKey),
    })
    const save = await fetch("/api/push/subscriptions", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(subscription.toJSON()),
    })
    if (!save.ok) throw new Error(`saving subscription failed: ${save.status}`)
    return "granted"
  } catch {
    // Permission is granted but the subscription never reached the backend; report "default"
    // so the button stays retryable instead of showing a false "Enabled".
    return "default"
  }
}
