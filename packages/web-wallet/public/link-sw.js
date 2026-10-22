// Lets a pot card on X open the wallet. X's player frame is sandboxed, so a tab it opens is too, and Chrome
// refuses a page with a cross-origin opener policy there. A navigation marked `card` is answered without the
// opener and embedder policies, isolated instead by Document-Isolation-Policy, so it still proves on threads
// where the browser supports that header. Every other request passes through untouched.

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
      headers.set("document-isolation-policy", "isolate-and-require-corp")
      return new Response(response.body, {
        status: response.status,
        statusText: response.statusText,
        headers,
      })
    }),
  )
})
