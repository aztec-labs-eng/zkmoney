// Display-only worker for the wallet's browser notifications: no push, no fetch handler, no caching.
// Its scope holds no page, so it never controls the wallet or the campaign's /push-sw.js scope.
// A click focuses a wallet tab and hands it the entry to open, or opens the entry's path when none is left.

self.addEventListener("notificationclick", (event) => {
  event.notification.close()
  const { entry, url } = event.notification.data || {}
  event.waitUntil(
    (async () => {
      const windows = await self.clients.matchAll({ type: "window", includeUncontrolled: true })
      const wallet = windows.find((client) => {
        const at = new URL(client.url)
        return at.origin === self.location.origin && !at.pathname.startsWith("/launch")
      })
      if (wallet) {
        await wallet.focus()
        wallet.postMessage({ type: "wallet-notification-open", entry })
        return
      }
      await self.clients.openWindow(new URL(url || "/", self.location.origin).href)
    })(),
  )
})
