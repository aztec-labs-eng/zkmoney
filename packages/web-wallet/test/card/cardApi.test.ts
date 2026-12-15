import { secp256k1 } from "@noble/curves/secp256k1"
import { hexToBytes } from "@noble/hashes/utils"
import { describe, expect, it } from "vitest"
import { authHeader, createCardApi, refusedStatus, signingPayload } from "../../src/card/cardApi"

const PRIV = "11".repeat(32)
const PUB = Buffer.from(secp256k1.getPublicKey(PRIV, true)).toString("hex")
const key = { privateKey: PRIV, publicKey: PUB }

function harness(reply: { status?: number; body?: unknown } = { body: {} }) {
  const calls: { url: string; init: RequestInit }[] = []
  const api = createCardApi({
    baseUrl: "http://card.test",
    nowSeconds: () => 1_800_000_000,
    key,
    fetch: async (url, init) => {
      calls.push({ url, init })
      return new Response(reply.body === undefined ? "" : JSON.stringify(reply.body), {
        status: reply.status ?? 200,
      })
    },
  })
  return { api, calls }
}

describe("Card API request signing", () => {
  it("signs sha256(method, path, ts, sha256hex(body)) with a low-s signature that verifies", () => {
    const header = authHeader(key, "POST", "/v1/cards", 1_800_000_000, '{"a":1}')
    const [pub, ts, sig] = header.split(".")
    expect(pub).toBe(PUB)
    expect(ts).toBe("1800000000")
    const digest = signingPayload("POST", "/v1/cards", 1_800_000_000, '{"a":1}')
    const parsed = secp256k1.Signature.fromCompact(sig!)
    expect(parsed.hasHighS()).toBe(false)
    expect(secp256k1.verify(hexToBytes(sig!), digest, hexToBytes(PUB), { lowS: true })).toBe(true)
  })

  it("binds the body, the path and the time into the signature", () => {
    const base = signingPayload("POST", "/v1/cards", 1, "{}")
    expect(signingPayload("POST", "/v1/cards", 1, '{"x":1}')).not.toEqual(base)
    expect(signingPayload("POST", "/v1/other", 1, "{}")).not.toEqual(base)
    expect(signingPayload("POST", "/v1/cards", 2, "{}")).not.toEqual(base)
    expect(signingPayload("GET", "/v1/cards", 1, "{}")).not.toEqual(base)
  })

  it("never signs two requests with the same time, so a quick repeat is not a replay", async () => {
    const { api, calls } = harness({ body: { cards: [] } })
    await api.cards.list()
    await api.cards.list()
    const tsOf = (i: number) =>
      String((calls[i].init.headers as Record<string, string>)["X-Card-Auth"]).split(".")[1]
    expect(Number(tsOf(1))).toBeGreaterThan(Number(tsOf(0)))
  })

  it("sends the header on each call and the JSON body only for a body", async () => {
    const { api, calls } = harness({ body: { cards: [] } })
    await api.cards.list()
    await api.withdrawals.create({ requestId: "0x1", amount: "5" })
    expect(calls[0]!.url).toBe("http://card.test/v1/cards")
    expect(calls[0]!.init.body).toBeUndefined()
    expect((calls[0]!.init.headers as Record<string, string>)["X-Card-Auth"]).toMatch(
      new RegExp(`^${PUB}\\.1800000000\\.[0-9a-f]{128}$`),
    )
    expect(calls[1]!.init.body).toBe('{"requestId":"0x1","amount":"5"}')
    // The signature covers the exact body that is sent.
    const [, ts, sig] = (calls[1]!.init.headers as Record<string, string>)["X-Card-Auth"]!.split(".")
    expect(Number(ts)).toBe(1_800_000_001)
    const digest = signingPayload("POST", "/v1/withdrawals", Number(ts), calls[1]!.init.body as string)
    expect(secp256k1.verify(hexToBytes(sig!), digest, hexToBytes(PUB))).toBe(true)
  })

  it("turns a refusal into a CardApiError with the server's code", async () => {
    const { api } = harness({ status: 409, body: { error: "exit_requested", message: "Exit pending" } })
    const err = await api.cards.issue().catch((e: unknown) => e)
    expect(err).toMatchObject({
      code: "card.refused",
      detail: "Exit pending",
      data: { status: "409", reason: "exit_requested" },
    })
    expect(refusedStatus(err)).toBe(409)
  })

  it("reports a transport failure as status 0", async () => {
    const api = createCardApi({
      baseUrl: "http://x",
      nowSeconds: () => 1,
      key,
      fetch: async () => {
        throw new Error("offline")
      },
    })
    await expect(api.vault()).rejects.toMatchObject({ code: "card.unreachable", detail: "offline" })
  })

  it("encodes card ids in the path it signs", async () => {
    const { api, calls } = harness()
    await api.cards.lock("a/b")
    expect(calls[0]!.url).toBe("http://card.test/v1/cards/a%2Fb/lock")
  })
})
