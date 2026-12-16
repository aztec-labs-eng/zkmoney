import { describe, expect, it } from "vitest"
import { WalletError } from "../../src/engine/errors"
import { deriveCardAuthKey, verifyCardRequest } from "../../src/card/cardAuth"
import { CardApiClient, cardRefusal } from "../../src/card/cardApiClient"

const ACCOUNT = `0x${"11".repeat(32)}`
const key = deriveCardAuthKey("0x77", "aa", 0)

type Seen = { url: string; method: string; headers: Record<string, string>; body: string }

function setup(answer: (seen: Seen) => { status?: number; body?: unknown; raw?: string }) {
  const seen: Seen[] = []
  let nonce = 0
  const client = new CardApiClient({
    accountApiUrl: "http://account.test",
    cardApiUrl: "http://card.test",
    now: () => 1_800_000_000_000,
    nonce: () => (nonce++).toString(16).padStart(16, "0"),
    fetch: (async (url: string, init: RequestInit) => {
      const entry: Seen = {
        url,
        method: String(init.method),
        headers: (init.headers ?? {}) as Record<string, string>,
        body: typeof init.body === "string" ? init.body : "",
      }
      seen.push(entry)
      const { status = 200, body, raw } = answer(entry)
      return new Response(raw ?? (body === undefined ? "" : JSON.stringify(body)), { status })
    }) as typeof fetch,
  })
  return { client, seen }
}

describe("CardApiClient", () => {
  it("signs a call so the server's verifier accepts it", async () => {
    const { client, seen } = setup(() => ({ body: [] }))
    client.useKey(ACCOUNT, key)
    await client.listVaults()
    const [call] = seen
    expect(call!.url).toBe("http://account.test/vaults")
    const verified = verifyCardRequest({
      header: call!.headers["x-card-auth"]!,
      publicKey: key.publicKey,
      method: "GET",
      path: "/vaults",
      body: "",
    })
    expect(verified).toMatchObject({ account: ACCOUNT, unixMs: 1_800_000_000_000 })
  })

  it("signs the body that it sends and a fresh nonce for each call", async () => {
    const { client, seen } = setup(() => ({ body: { nonce: "n" } }))
    client.useKey(ACCOUNT, key)
    await client.requestWithdrawal("0xabc", "5")
    await client.requestWithdrawal("0xabc", "5")
    expect(seen[0]!.body).toBe('{"units":"5"}')
    const nonces = seen.map((s) => s.headers["x-card-auth"]!.split(".")[2])
    expect(new Set(nonces).size).toBe(2)
    expect(
      verifyCardRequest({
        header: seen[0]!.headers["x-card-auth"]!,
        publicKey: key.publicKey,
        method: "POST",
        path: "/vaults/0xabc/withdrawals",
        body: seen[0]!.body,
      }),
    ).not.toBeNull()
  })

  it("sends the challenge and the bind unsigned, to account-api", async () => {
    const { client, seen } = setup(() => ({ body: { ok: true } }))
    await client.challenge(ACCOUNT)
    expect(seen[0]!.headers["x-card-auth"]).toBeUndefined()
    expect(seen[0]!.url).toBe("http://account.test/auth/challenge")
  })

  it("refuses a signed call before a key is bound", async () => {
    const { client, seen } = setup(() => ({ body: [] }))
    await expect(client.listCards()).rejects.toMatchObject({ code: "card.unbound" })
    expect(seen).toHaveLength(0)
  })

  it("keeps a refusal's status, code and body", async () => {
    const { client } = setup(() => ({
      status: 409,
      body: { error: "not_available", message: "held", availableUnits: "7", reasons: ["open_txn"] },
    }))
    client.useKey(ACCOUNT, key)
    const err = await client.requestWithdrawal("0xabc", "99").catch((e: unknown) => e)
    expect(err).toBeInstanceOf(WalletError)
    expect(cardRefusal(err)).toMatchObject({
      status: 409,
      error: "not_available",
      data: { availableUnits: "7", reasons: ["open_txn"] },
    })
  })

  it("reports a tier 2 stub's 501 code", async () => {
    const { client, seen } = setup(() => ({ status: 501, body: { error: "CARD_SECRETS_NOT_AVAILABLE" } }))
    client.useKey(ACCOUNT, key)
    const err = await client.secrets("card_1").catch((e: unknown) => e)
    expect(cardRefusal(err)).toMatchObject({ status: 501, error: "CARD_SECRETS_NOT_AVAILABLE" })
    expect(seen[0]!.url).toBe("http://card.test/cards/card_1/secrets")
  })

  it("reports an answer that is not JSON as malformed", async () => {
    const { client } = setup(() => ({ raw: "<html>" }))
    client.useKey(ACCOUNT, key)
    await expect(client.listCards()).rejects.toMatchObject({ code: "card.malformed" })
  })

  it("sends the card routes to card-api with the paths of api.md", async () => {
    const { client, seen } = setup(() => ({ body: {} }))
    client.useKey(ACCOUNT, key)
    await client.issueCard("0xvault")
    await client.lock("c1")
    await client.unlock("c1")
    await client.replace("c1")
    await client.cancel("c1")
    await client.reportUnauthorized("c1")
    await client.updateContact({ email: "a@b.c" })
    await client.correctApplication({
      email: "a@b.c",
      phone: "+1",
      firstName: "A",
      lastName: "B",
      birthDate: "2000-01-01",
      countryOfResidence: "GB",
    })
    await client.cosignAddCard("c1")
    await client.decisions("c1")
    expect(seen.map((s) => `${s.method} ${s.url.replace(/^http:\/\/(\w+)\.test/, "$1")}`)).toEqual([
      "POST card/cards",
      "POST card/cards/c1/lock",
      "POST card/cards/c1/unlock",
      "POST card/cards/c1/replace",
      "POST card/cards/c1/cancel",
      "POST card/cards/c1/report-unauthorized",
      "PUT card/contact",
      "PUT card/applications/me",
      "POST account/cards/c1/cosign-add",
      "GET account/decisions?card=c1",
    ])
  })
})
