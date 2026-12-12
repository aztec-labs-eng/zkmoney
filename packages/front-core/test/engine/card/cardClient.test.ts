import { secp256k1 } from "@noble/curves/secp256k1"
import { sha256 } from "@noble/hashes/sha2"
import { bytesToHex, hexToBytes, utf8ToBytes } from "@noble/hashes/utils"
import { describe, expect, it } from "vitest"
import { createCardClient, type CardEndpoints } from "../../../src/engine/card/cardClient"
import { WalletError } from "../../../src/engine/errors"

const KEY = hexToBytes("00".repeat(31) + "07")
const PUBLIC_KEY = bytesToHex(secp256k1.getPublicKey(KEY, false))
const NOW = 1_800_000_000
const endpoints: CardEndpoints = {
  vaultManager: "https://card.test/vm",
  cardApi: "https://card.test/api/",
  cosigner: "https://card.test/cosign",
  view: "https://card.test/view",
}

/** The digest the Card System checks (`packages/card-system/src/auth.ts` in zkmoney-card). */
const requestDigest = (method: string, path: string, ts: number, body: string) =>
  sha256(utf8ToBytes(`${method}\n${path}\n${ts}\n${bytesToHex(sha256(utf8ToBytes(body)))}`))

/** The app's side, as the sdk's `signCardRequest` does it. */
const signCardRequest = (key: Uint8Array, method: string, path: string, body: string, ts: number) =>
  `${bytesToHex(secp256k1.getPublicKey(key, false))}.${ts}.${bytesToHex(
    secp256k1
      .sign(requestDigest(method, path, ts, body), key, { lowS: true, prehash: false })
      .toCompactRawBytes(),
  )}`

type Seen = { method: string; url: URL; body: string; signedBy: string }

/**
 * The Card System's side of the wire: it checks `x-card-auth` over the route and the body as the
 * services' `verifyRequest` does, then answers from `routes`.
 */
function fakeServer(routes: Record<string, (seen: Seen) => { status: number; body: unknown }>) {
  const seen: Seen[] = []
  const fetchFn = (async (input: string, init: RequestInit) => {
    const url = new URL(input)
    const method = init.method ?? "GET"
    const body = (init.body as string | undefined) ?? ""
    const [pub, ts, sig] = ((init.headers as Record<string, string>)["x-card-auth"] ?? "").split(
      ".",
    )
    // The route is the service's path with its base path removed.
    const route = url.pathname.replace(/^\/(vm|api|cosign|view)/, "")
    const ok =
      !!pub &&
      secp256k1.verify(
        hexToBytes(sig!),
        requestDigest(method, route, Number(ts), body),
        hexToBytes(pub),
        { prehash: false },
      )
    const record = { method, url, body, signedBy: pub ?? "" }
    seen.push(record)
    const reply = !ok
      ? { status: 401, body: { error: "bad signature" } }
      : (routes[`${method} ${route}`] ?? (() => ({ status: 404, body: { error: "not found" } })))(
          record,
        )
    return new Response(JSON.stringify(reply.body), { status: reply.status })
  }) as unknown as typeof fetch
  return { seen, fetchFn }
}

const clientOver = (fetchFn: typeof fetch) =>
  createCardClient({
    endpoints,
    fetch: fetchFn,
    sign: (method, path, body, ts) => signCardRequest(KEY, method, path, body, ts),
    nowSeconds: () => NOW,
  })

describe("card client", () => {
  it("signs each request over its route and body, and sends it to its service", async () => {
    const { seen, fetchFn } = fakeServer({
      "POST /vaults": () => ({ status: 201, body: { vault: "0xv" } }),
      "POST /applications": () => ({ status: 202, body: { status: "pending" } }),
      "GET /cards": () => ({ status: 200, body: { cards: [{ card_id: "card_a" }] } }),
    })
    const client = clientOver(fetchFn)
    await client.registerVault("0xv", { address: "0xv" } as never)
    expect(
      await client.apply({ kyc: { proof: "t" }, personHash: "0xp", disclosuresAcceptedAt: "now" }),
    ).toEqual({ status: "pending" })
    expect(await client.cards()).toEqual([{ card_id: "card_a" }])
    expect(seen.map((s) => `${s.method} ${s.url.href}`)).toEqual([
      "POST https://card.test/vm/vaults",
      "POST https://card.test/api/applications",
      "GET https://card.test/api/cards",
    ])
    expect(new Set(seen.map((s) => s.signedBy))).toEqual(new Set([PUBLIC_KEY]))
    expect(JSON.parse(seen[0]!.body)).toEqual({ vault: "0xv", keys: { address: "0xv" } })
    expect(seen[2]!.body).toBe("")
  })

  it("signs a details request without its query and sends the session key in it", async () => {
    const { seen, fetchFn } = fakeServer({
      "GET /cards/card_a/details": () => ({ status: 200, body: { encrypted: "e", iv: "i" } }),
    })
    const reply = await clientOver(fetchFn).details("card_a", "a+b/c=")
    expect(reply).toEqual({ encrypted: "e", iv: "i" })
    expect(seen[0]!.url.searchParams.get("sessionKey")).toBe("a+b/c=")
  })

  it("reads a co-signed withdrawal into the Vault call's arguments", async () => {
    const { seen, fetchFn } = fakeServer({
      "POST /withdrawals": () => ({
        status: 200,
        body: {
          vault: "0xv",
          amount: "20000000000000000000",
          nonce: "5",
          expiry: "6",
          signature: "ab",
        },
      }),
    })
    const signed = await clientOver(fetchFn).cosign(20n * 10n ** 18n)
    expect(signed).toEqual({ amount: 20n * 10n ** 18n, nonce: "5", expiry: "6", signature: "ab" })
    expect(seen[0]!.body).toBe('{"amount":"20000000000000000000"}')
  })

  it("posts lock, unlock and replace to the card's own route", async () => {
    const { seen, fetchFn } = fakeServer({
      "POST /cards/card_a/lock": () => ({ status: 200, body: { locked: true } }),
      "POST /cards/card_a/unlock": () => ({ status: 200, body: { locked: false } }),
      "POST /cards/card_a/replace": () => ({ status: 201, body: { cardId: "card_b" } }),
    })
    const client = clientOver(fetchFn)
    await client.lock("card_a")
    await client.unlock("card_a")
    expect(await client.replace("card_a")).toEqual({ cardId: "card_b" })
    expect(seen.map((s) => s.url.pathname)).toEqual([
      "/api/cards/card_a/lock",
      "/api/cards/card_a/unlock",
      "/api/cards/card_a/replace",
    ])
  })

  it.each([
    [401, "card.unauthorized"],
    [451, "card.region"],
    [503, "card.unreachable"],
    [409, "card.refused"],
  ] as const)("turns a %i reply into %s", async (status, code) => {
    const { fetchFn } = fakeServer({ "GET /vault": () => ({ status, body: { error: "no" } }) })
    const failure = await clientOver(fetchFn)
      .vault()
      .catch((e: unknown) => e)
    expect(failure).toBeInstanceOf(WalletError)
    expect((failure as WalletError).code).toBe(code)
  })

  it("turns a network failure into card.unreachable", async () => {
    const failure = await clientOver((async () => {
      throw new TypeError("fetch failed")
    }) as unknown as typeof fetch)
      .history()
      .catch((e: unknown) => e)
    expect((failure as WalletError).code).toBe("card.unreachable")
  })

  it("is refused by a service that holds another key", async () => {
    const { fetchFn } = fakeServer({ "GET /vault": () => ({ status: 200, body: {} }) })
    const wrong = createCardClient({
      endpoints,
      fetch: fetchFn,
      // A signature over another body than the one sent.
      sign: (method, path, _body, ts) => signCardRequest(KEY, method, path, "tampered", ts),
      nowSeconds: () => NOW,
    })
    // A GET body is empty, so a signature over "tampered" cannot verify.
    const failure = await wrong.vault().catch((e: unknown) => e)
    expect((failure as WalletError).code).toBe("card.unauthorized")
  })
})
