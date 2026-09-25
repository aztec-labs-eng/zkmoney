// Plain service worker for web push: notification display, click handling, and best-effort
// receipt reporting. No fetch handler, no offline caching (per the web-push-api reference).

// The campaign's path on the shared origin, read off this file's own URL (/launch/push-sw.js):
// the API and the page to open live under it.
const BASE = self.location.pathname.replace(/\/[^/]*$/, "")

// Best-effort receipt back to the backend; the payload's notification id is the token. Failures
// are swallowed: receipts are self-reported extras, never worth breaking display or click
// handling over, and the server treats missing ones as unknown.
const reportReceipt = (id, event) =>
  id
    ? fetch(`${BASE}/api/push/receipts`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ id, event }),
        keepalive: true,
      }).catch(() => {})
    : Promise.resolve()

self.addEventListener("push", (event) => {
  let payload = {}
  try {
    payload = event.data ? event.data.json() : {}
  } catch {
    // Non-JSON payload; fall back to defaults below.
  }
  const title = payload.title || "zk.money"
  const options = {
    body: payload.body || "",
    tag: payload.tag || undefined,
    data: { id: payload.id || null, url: payload.url || `${BASE}/` },
  }
  event.waitUntil(
    self.registration
      .showNotification(title, options)
      .then(() => reportReceipt(payload.id, "delivered")),
  )
})

self.addEventListener("notificationclick", (event) => {
  event.notification.close()
  const clicked = reportReceipt(event.notification.data?.id, "clicked")
  const target = new URL(event.notification.data?.url || `${BASE}/`, self.location.origin)
  if (target.origin !== self.location.origin) {
    event.waitUntil(clicked)
    return
  }

  event.waitUntil(
    Promise.all([
      clicked,
      (async () => {
        const windows = await self.clients.matchAll({ type: "window", includeUncontrolled: true })
        for (const client of windows) {
          if (new URL(client.url).origin === self.location.origin && "focus" in client) {
            await client.focus()
            return
          }
        }
        await self.clients.openWindow(target.href)
      })(),
    ]),
  )
})

// Fired on user dismissal, but platforms differ (some also fire it for the programmatic close()
// in the click handler above); the server records dismissed_at independently and treats a click
// as the stronger signal, so the ambiguity stays interpretable.
self.addEventListener("notificationclose", (event) => {
  event.waitUntil(reportReceipt(event.notification.data?.id, "dismissed"))
})
