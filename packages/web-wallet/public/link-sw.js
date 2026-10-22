// Lets a pot card on X open the wallet. X's player frame is sandboxed, so a tab it opens is too, and Chrome
// refuses a cross-origin-isolated page there. A navigation marked `card` is answered without the isolation
// headers; that tab proves single-threaded. Every other request passes through untouched.

self.addEventListener("install", () => self.skipWaiting())
self.addEventListener("activate", (event) => event.waitUntil(self.clients.claim()))

self.addEventListener("fetch", (event) => {
  const request = event.request
  if (request.mode !== "navigate" || !new URL(request.url).searchParams.has("card")) return
  event.respondWith(
    fetch(request).then((response) => {
      const headers = new Headers(response.headers)
      headers.delete("cross-origin-opener-policy")
      headers.delete("cross-origin-embedder-policy")
      return new Response(response.body, {
        status: response.status,
        statusText: response.statusText,
        headers,
      })
    }),
  )
})
