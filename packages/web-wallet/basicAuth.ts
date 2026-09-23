// Optional HTTP basic auth for the vite dev/preview server, on when a user is configured (empty
// counts as unset): `BASIC_AUTH_USER=… BASIC_AUTH_PASS=… pnpm preview` rehearses the challenge the
// deployed CDN applies in its viewer-request function (credential in the distribution's
// KeyValueStore — see iac/modules/app-tier/modules/web-wallet).
//
// packages/web-faucet carries its own copy of the same primitive (independent Vercel project).
export type BasicAuthVerdict = "off" | "ok" | "challenge"

function safeEqual(a: string, b: string): boolean {
  const ea = new TextEncoder().encode(a)
  const eb = new TextEncoder().encode(b)
  if (ea.length !== eb.length) return false
  let diff = 0
  for (let i = 0; i < ea.length; i++) diff |= ea[i] ^ eb[i]
  return diff === 0
}

export function checkBasicAuth(
  authorizationHeader: string | null | undefined,
  env: Record<string, string | undefined> = process.env,
): BasicAuthVerdict {
  const user = env.BASIC_AUTH_USER || ""
  if (!user) return "off"
  const pass = env.BASIC_AUTH_PASS || ""

  if (authorizationHeader?.startsWith("Basic ")) {
    try {
      const decoded = atob(authorizationHeader.slice(6))
      const sep = decoded.indexOf(":")
      if (
        sep !== -1 &&
        safeEqual(decoded.slice(0, sep), user) &&
        safeEqual(decoded.slice(sep + 1), pass)
      ) {
        return "ok"
      }
    } catch {
      // malformed base64
    }
  }
  return "challenge"
}

export const BASIC_AUTH_CHALLENGE = 'Basic realm="zk.money wallet"'

export const BRIDGE_PATH = "/bridge.html"
// A shared link lands in a chat as /link#… or /request#…; the crawler behind the card fetches the
// path alone and cannot answer a challenge. The two pages and the card image are public to GET
// and HEAD, as on the CDN. Exact paths: nothing under them, and /claim stays gated.
const LINK_PREVIEW_PATHS = new Set(["/og.png", "/link", "/request"])

/** Whether the request is served without a credential: the campaign's bridge frame, or a link preview. */
export function isPublicPath(method: string | undefined, path: string): boolean {
  if (path === BRIDGE_PATH) return true
  return (method === "GET" || method === "HEAD") && LINK_PREVIEW_PATHS.has(path)
}
