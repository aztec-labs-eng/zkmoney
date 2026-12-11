import { describe, expect, it, vi } from "vitest"
import { WalletError } from "../../src/engine/errors"
import { CardClient, cardRefusal, type CardSessionSigner } from "../../src/card/cardClient"

const CARD = "http://card.test"
const VAULT = "http://vault.test"

type Call = { url: string; method: string; headers: Record<string, string>; body: unknown }

/** A fetch that answers from `routes`, and records each call. */
function fakeFetch(routes: Record<string, (call: Call) => { status?: number; body?: unknown }>) {
  const calls: Call[] = []
  const impl = vi.fn(async (url: string, init: RequestInit) => {
    const call: Call = {
      url,
      method: init.method ?? "GET",
      headers: (init.headers ?? {}) as Record<string, string>,
      body: init.body === undefined ? undefined : JSON.parse(init.body as string),
    }
    calls.push(call)
    const route = routes[`${call.method} ${url.replace(CARD, "").replace(VAULT, "")}`]
    if (!route) return new Response(JSON.stringify({ error: "not_found" }), { status: 404 })
    const out = route(call)
    return new Response(out.body === undefined ? "" : JSON.stringify(out.body), {
      status: out.status ?? 200,
    })
  })
  return { impl: impl as unknown as typeof fetch, calls }
}

const signer = (): CardSessionSigner & { signed: string[] } => {
  const signed: string[] = []
  return {
    signed,
    publicKey: { x: "0x11", y: "0x22" },
    signChallenge: async (nonce) => {
      signed.push(nonce)
      return { s: "aa".repeat(32), e: "bb".repeat(32) }
    },
  }
}

const sessionRoutes = (token = "tok-1") => ({
  "POST /session/challenge": () => ({ body: { nonce: "555" } }),
  "POST /session": () => ({ body: { token, userId: "u" } }),
})

describe("CardClient session", () => {
  it("signs the challenge with the session key, and sends the token on each call", async () => {
    const { impl, calls } = fakeFetch({
      ...sessionRoutes(),
      "GET /application": () => ({ body: { status: "approved" } }),
    })
    const s = signer()
    const client = new CardClient({ cardApiUrl: CARD, vaultApiUrl: VAULT, signer: s, fetch: impl })
    expect(await client.application()).toEqual({ status: "approved" })
    expect(s.signed).toEqual(["555"])
    expect(calls[0]!.body).toEqual({ publicKey: { x: "0x11", y: "0x22" } })
    expect(calls[1]!.body).toEqual({
      publicKey: { x: "0x11", y: "0x22" },
      nonce: "555",
      signature: { s: "aa".repeat(32), e: "bb".repeat(32) },
    })
    expect(calls[2]!.headers.Authorization).toBe("Bearer tok-1")
  })

  it("opens one session for calls made at once", async () => {
    const { impl, calls } = fakeFetch({
      ...sessionRoutes(),
      "GET /cards": () => ({ body: [] }),
      "GET /application": () => ({ body: { status: "pending" } }),
    })
    const client = new CardClient({ cardApiUrl: CARD, vaultApiUrl: VAULT, signer: signer(), fetch: impl })
    await Promise.all([client.cards(), client.application()])
    expect(calls.filter((c) => c.url.endsWith("/session")).length).toBe(1)
  })

  it("opens a new session once when the services answer 401", async () => {
    let tokens = 0
    let first = true
    const { impl, calls } = fakeFetch({
      "POST /session/challenge": () => ({ body: { nonce: "1" } }),
      "POST /session": () => ({ body: { token: `tok-${++tokens}` } }),
      "GET /cards": (call) => {
        if (first) {
          first = false
          return { status: 401, body: { error: "unauthorized" } }
        }
        expect(call.headers.Authorization).toBe("Bearer tok-2")
        return { body: [] }
      },
    })
    const client = new CardClient({ cardApiUrl: CARD, vaultApiUrl: VAULT, signer: signer(), fetch: impl })
    expect(await client.cards()).toEqual([])
    expect(calls.filter((c) => c.url.endsWith("/session")).length).toBe(2)
  })

  it("does not loop on a second 401", async () => {
    const { impl } = fakeFetch({
      ...sessionRoutes(),
      "GET /cards": () => ({ status: 401, body: { error: "unauthorized" } }),
    })
    const client = new CardClient({ cardApiUrl: CARD, vaultApiUrl: VAULT, signer: signer(), fetch: impl })
    await expect(client.cards()).rejects.toMatchObject({ code: "cardService.refused" })
  })
})

describe("CardClient request shapes", () => {
  const make = (routes: Parameters<typeof fakeFetch>[0]) => {
    const f = fakeFetch({ ...sessionRoutes(), ...routes })
    return { ...f, client: new CardClient({ cardApiUrl: CARD, vaultApiUrl: VAULT, signer: signer(), fetch: f.impl }) }
  }
  const last = (calls: Call[]) => calls[calls.length - 1]!

  it("applies with the KYC data under `kyc`", async () => {
    const { client, calls } = make({ "POST /apply": () => ({ body: { status: "pending" } }) })
    await client.apply({ firstName: "A" })
    expect(last(calls)).toMatchObject({ method: "POST", body: { kyc: { firstName: "A" } } })
  })

  it("issues a card with the request id and the card it replaces", async () => {
    const { client, calls } = make({ "POST /cards/issue": () => ({ body: { cardId: "c1" } }) })
    expect(await client.issueCard("req-12345678", "old")).toEqual({ cardId: "c1" })
    expect(last(calls).body).toEqual({ requestId: "req-12345678", replaces: "old" })
  })

  it("locks and unlocks a card by id", async () => {
    const { client, calls } = make({
      "POST /cards/c%2F1/lock": () => ({ body: { locked: true, providerApplied: true } }),
      "POST /cards/c%2F1/unlock": () => ({ body: { locked: false, providerApplied: false } }),
    })
    expect((await client.lock("c/1")).locked).toBe(true)
    expect((await client.unlock("c/1")).providerApplied).toBe(false)
    expect(last(calls).url).toBe(`${CARD}/cards/c%2F1/unlock`)
  })

  it("asks for card details with the session id in a header", async () => {
    const { client, calls } = make({ "GET /cards/c1/details": () => ({ body: { encryptedPan: {} } }) })
    await client.details("c1", "sess-key")
    expect(last(calls).headers.SessionId).toBe("sess-key")
  })

  it("registers a card with the Vault, the controller, the salt and the sealed keys", async () => {
    const { client, calls } = make({ "POST /cards/c1/register": () => ({ body: { status: "pending" } }) })
    const body = { vault: "0xabc", controller: "0xdef", salt: "424242", keysCiphertext: "v1.xyz" }
    await client.register("c1", body)
    expect(last(calls).body).toEqual(body)
  })

  it("reads the Vault's figures and history by address, from the Vault API", async () => {
    const { client, calls } = make({
      "GET /vault?vault=0xabc": () => ({ body: { vault: "0xabc", depositedUnits: "5" } }),
      "GET /history?vault=0xabc": () => ({ body: { approvals: [], vaultTxs: [], shortfalls: [] } }),
      "GET /vaults": () => ({ body: ["0xabc"] }),
    })
    expect((await client.vault("0xabc")).depositedUnits).toBe("5")
    expect((await client.history("0xabc")).approvals).toEqual([])
    expect(await client.vaults()).toEqual(["0xabc"])
    expect(calls.filter((c) => c.url.startsWith(VAULT)).length).toBe(3)
  })

  it("asks for a co-signature with the amount as a decimal string", async () => {
    const { client, calls } = make({
      "POST /withdraw": () => ({
        body: { vault: "0xabc", amountUnits: "7", expiry: 1, nonce: "9", signature: { s: "a", e: "b" } },
      }),
    })
    await client.withdraw("0xabc", 7n)
    expect(last(calls).body).toEqual({ vault: "0xabc", amountUnits: "7" })
  })
})

describe("CardClient error mapping", () => {
  const make = (routes: Parameters<typeof fakeFetch>[0]) => {
    const f = fakeFetch({ ...sessionRoutes(), ...routes })
    return new CardClient({ cardApiUrl: CARD, vaultApiUrl: VAULT, signer: signer(), fetch: f.impl })
  }

  it("maps a refusal to cardService.refused with its status and error", async () => {
    const client = make({ "POST /apply": () => ({ status: 503, body: { error: "paused" } }) })
    const err = await client.apply({}).catch((e: unknown) => e)
    expect(err).toBeInstanceOf(WalletError)
    expect(cardRefusal(err)).toEqual({ status: 503, error: "paused", availableUnits: undefined, retry: false })
  })

  it("keeps how much a refused co-signature could release", async () => {
    const client = make({
      "POST /withdraw": () => ({ status: 409, body: { error: "INSUFFICIENT_FUNDS", availableUnits: "40" } }),
    })
    const err = await client.withdraw("0xabc", 100n).catch((e: unknown) => e)
    expect(cardRefusal(err)).toMatchObject({ status: 409, error: "INSUFFICIENT_FUNDS", availableUnits: "40" })
  })

  it("marks a provider outage as retryable", async () => {
    const client = make({
      "POST /cards/issue": () => ({
        status: 502,
        body: { error: "provider_failed", retry: true, detail: "x" },
      }),
    })
    const err = await client.issueCard("req-12345678").catch((e: unknown) => e)
    expect(cardRefusal(err)).toMatchObject({ status: 502, error: "provider_failed", retry: true })
  })

  it("maps an unreadable body to cardService.malformed", async () => {
    const client = make({ "GET /cards": () => ({ body: undefined }) })
    await expect(client.cards()).rejects.toMatchObject({ code: "cardService.malformed" })
  })

  it("returns undefined for an error that is not a refusal", () => {
    expect(cardRefusal(new Error("x"))).toBeUndefined()
    expect(cardRefusal(new WalletError("timeout"))).toBeUndefined()
  })
})
