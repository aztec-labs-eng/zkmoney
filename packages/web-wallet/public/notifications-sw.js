// Display-only worker for the wallet's browser notifications: no push, no fetch handler, no caching.
// Its scope holds no page, so it never controls the wallet.
// A click focuses a wallet tab and hands it the entry to open, or opens the entry's path when none is left.

self.addEventListener("notificationclick", (event) => {
  event.notification.close()
  const { entry, url } = event.notification.data || {}
  event.waitUntil(
    (async () => {
      const [wallet] = await self.clients.matchAll({ type: "window", includeUncontrolled: true })
      if (wallet) {
        await wallet.focus()
        wallet.postMessage({ type: "wallet-notification-open", entry })
        return
      }
      await self.clients.openWindow(new URL(url || "/", self.location.origin).href)
    })(),
  )
})
