import { describe, expect, it } from "vitest"
import { CardApi, CardApiError, SandboxApi, type FetchLike } from "../src/api.js"
import { deriveCardAuthKey, requestDigest } from "../src/auth.js"
import { fromHex, toHex, verifyDigest } from "../src/p256.js"

type Seen = { url: string; method: string; headers: Record<string, string>; body?: string }

function fakeFetch(status: number, reply: unknown, seen: Seen[]): FetchLike {
  return async (url, init) => {
    seen.push({ url, method: init.method, headers: init.headers, body: init.body })
    return { status, text: async () => (reply === undefined ? "" : JSON.stringify(reply)) }
  }
}

const KEY = deriveCardAuthKey(new Uint8Array(32).fill(7), "aabbccdd")

describe("CardApi", () => {
  it("sends the two auth calls with no signature", async () => {
    const seen: Seen[] = []
    const api = new CardApi({
      baseUrl: "http://card.test",
      account: "0x0abc",
      fetch: fakeFetch(200, { serverSalt: "aa", nonce: "n", expiresAt: "1" }, seen),
    })
    await api.challenge()
    expect(seen[0]!.url).toBe("http://card.test/auth/challenge")
    expect(seen[0]!.headers["x-card-sig"]).toBeUndefined()
    expect(JSON.parse(seen[0]!.body!)).toEqual({ account: "0x0abc" })
  })

  it("refuses a signed call before the account is bound", async () => {
    const api = new CardApi({ baseUrl: "http://card.test", account: "0x0abc", fetch: fakeFetch(200, [], []) })
    await expect(api.cards()).rejects.toThrow(/Bind the account first/)
  })

  it("signs each later request over method, path, body hash and time", async () => {
    const seen: Seen[] = []
    const api = new CardApi({
      baseUrl: "http://card.test",
      account: "0x0abc",
      requestNonce: false,
      fetch: fakeFetch(200, { status: "received", applicationId: "a1" }, seen),
      now: () => 1765000000,
    })
    api.useKey(KEY)
    await api.apply({ kycProof: "dev-test-proof", phone: "+520000", email: "a@b.c", disclosuresAccepted: true })
    const call = seen[0]!
    expect(call.headers["x-card-account"]).toBe("0x0abc")
    expect(call.headers["x-card-time"]).toBe("1765000000")
    const sigText = call.headers["x-card-sig"]!
    const sig = Uint8Array.from(atob(sigText.replace(/-/g, "+").replace(/_/g, "/")), (c) => c.charCodeAt(0))
    const digest = requestDigest("POST", "/applications", call.body!, 1765000000)
    expect(verifyDigest(KEY.publicKey, digest, fromHex(toHex(sig)))).toBe(true)
  })

  it("signs and sends a fresh nonce with each request by default", async () => {
    const seen: Seen[] = []
    const api = new CardApi({
      baseUrl: "http://card.test",
      account: "0x0abc",
      fetch: fakeFetch(200, [], seen),
      now: () => 7,
    })
    api.useKey(KEY)
    await api.cards()
    await api.cards()
    const [a, b] = seen
    expect(a!.headers["x-card-nonce"]).toMatch(/^[0-9a-f]{32}$/)
    expect(a!.headers["x-card-nonce"]).not.toBe(b!.headers["x-card-nonce"])
    const sig = Uint8Array.from(atob(a!.headers["x-card-sig"]!.replace(/-/g, "+").replace(/_/g, "/")), (c) => c.charCodeAt(0))
    const digest = requestDigest("GET", "/cards", "", 7, a!.headers["x-card-nonce"])
    expect(verifyDigest(KEY.publicKey, digest, sig)).toBe(true)
    expect(verifyDigest(KEY.publicKey, requestDigest("GET", "/cards", "", 7), sig)).toBe(false)
  })

  it("signs the exact path of a card call", async () => {
    const seen: Seen[] = []
    const api = new CardApi({ baseUrl: "http://card.test", account: "0x0abc", fetch: fakeFetch(200, { status: "locked_user" }, seen), now: () => 5 })
    api.useKey(KEY)
    await api.lock("card-9")
    expect(seen[0]!.url).toBe("http://card.test/cards/card-9/lock")
    expect(seen[0]!.method).toBe("POST")
    expect(seen[0]!.body).toBeUndefined()
  })

  it("turns an error body into a CardApiError with its code", async () => {
    const api = new CardApi({
      baseUrl: "http://card.test",
      account: "0x0abc",
      fetch: fakeFetch(409, { code: "not_available_funds", message: "no", withdrawableCents: "100" }, []),
    })
    api.useKey(KEY)
    const error = await api.cosignWithdraw("0x1", 5n).catch((e: unknown) => e)
    expect(error).toBeInstanceOf(CardApiError)
    expect((error as CardApiError).status).toBe(409)
    expect((error as CardApiError).code).toBe("not_available_funds")
    expect((error as CardApiError).body?.withdrawableCents).toBe("100")
  })

  it("keeps a 501 stub as a not_available error", async () => {
    const api = new CardApi({
      baseUrl: "http://card.test",
      account: "0x0abc",
      fetch: fakeFetch(501, { code: "not_available", message: "stub", feature: "card_details_reveal" }, []),
    })
    api.useKey(KEY)
    await expect(api.cardDetails("c1")).rejects.toMatchObject({ code: "not_available", status: 501 })
  })

  it("sends amounts as decimal strings", async () => {
    const seen: Seen[] = []
    const api = new CardApi({ baseUrl: "http://card.test", account: "0x0abc", fetch: fakeFetch(200, {}, seen) })
    api.useKey(KEY)
    await api.cosignWithdraw("0x1", 12345678901234567890n)
    expect(JSON.parse(seen[0]!.body!)).toEqual({ vault: "0x1", amountUnits: "12345678901234567890" })
  })
})

describe("SandboxApi", () => {
  it("posts a provider event to the sandbox path with no card auth", async () => {
    const seen: Seen[] = []
    const sandbox = new SandboxApi({ baseUrl: "http://rain.test", fetch: fakeFetch(200, { txnId: "t1" }, seen) })
    await sandbox.run({ op: "authorize", cardId: "c1", amountCents: "500", mcc: "5812" })
    expect(seen[0]!.url).toBe("http://rain.test/sandbox/authorize")
    expect(seen[0]!.headers["x-card-sig"]).toBeUndefined()
    expect(JSON.parse(seen[0]!.body!)).toEqual({ cardId: "c1", amountCents: "500", mcc: "5812" })
  })
})
