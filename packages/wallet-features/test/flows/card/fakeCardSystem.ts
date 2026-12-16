/**
 * An in-memory Card System over `fetch`, for the card flow tests: the routes and answers of the real
 * services, with the real request-signature check (`verifyCardRequest`).
 */
import { verifyCardRequest } from "@obsidion/front-core/headless"

export interface FakeCardSystem {
  fetch: typeof fetch
  calls: { method: string; path: string; body: string }[]
  /** Account (lowercase) to its bound card auth public key (hex). */
  keys: Map<string, string>
  binds: Record<string, unknown>[]
  /** Set a route's answer; the default for an unset route is 404. */
  routes: Map<string, (body: string) => { status: number; body: unknown }>
  /** Count of calls rejected as not bound. */
  forgetKeys(): void
}

export function fakeCardSystem(): FakeCardSystem {
  const calls: FakeCardSystem["calls"] = []
  const keys = new Map<string, string>()
  const binds: Record<string, unknown>[] = []
  const routes: FakeCardSystem["routes"] = new Map()
  const seen = new Set<string>()
  const answer = (status: number, body: unknown) => new Response(JSON.stringify(body), { status })

  const handler = (async (url: string, init: RequestInit = {}) => {
    const { pathname, search } = new URL(url)
    const path = pathname + search
    const method = String(init.method ?? "GET")
    const body = typeof init.body === "string" ? init.body : ""
    calls.push({ method, path, body })
    if (pathname === "/auth/challenge") {
      return answer(200, {
        serverSalt: "aabbccddeeff00112233445566778899",
        saltEpoch: 0,
        expiry: Date.now() + 300_000,
      })
    }
    if (pathname === "/auth/bind") {
      const parsed = JSON.parse(body) as { account: string; cardAuthPub: string }
      binds.push(parsed)
      keys.set(parsed.account.toLowerCase(), parsed.cardAuthPub)
      return answer(200, { ok: true })
    }
    const header = (init.headers as Record<string, string> | undefined)?.["x-card-auth"]
    const account = header?.split(".")[0]?.toLowerCase()
    const pub = account ? keys.get(account) : undefined
    if (!header) return answer(401, { error: "card_auth_required" })
    if (!pub) return answer(401, { error: "card_auth_not_bound" })
    const verified = verifyCardRequest({
      header,
      publicKey: Uint8Array.from(Buffer.from(pub, "hex")),
      method,
      path,
      body,
    })
    if (!verified) return answer(401, { error: "card_auth_bad_signature" })
    if (seen.has(verified.nonce)) return answer(401, { error: "card_auth_replay" })
    seen.add(verified.nonce)
    const route = routes.get(`${method} ${pathname}`)
    if (!route) return answer(404, { error: "not_found" })
    const out = route(body)
    return answer(out.status, out.body)
  }) as typeof fetch

  return { fetch: handler, calls, keys, binds, routes, forgetKeys: () => keys.clear() }
}
