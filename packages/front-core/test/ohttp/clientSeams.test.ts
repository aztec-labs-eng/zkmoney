// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { REFUSAL_FIELD, type BhttpRequest } from "@obsidion/ohttp"
import { PredicateScreeningService } from "../../src/core/services/screening/PredicateScreeningService"
import { AccountServiceClient } from "../../src/oxide/accountServiceClient"
import { createOhttpFetch } from "../../src/ohttp/ohttpFetch"
import { fakeRelay, type Target } from "./fakeRelay"

const json = (body: unknown) => ({
  status: 200,
  headers: [["content-type", "application/json"]] as [string, string][],
  body: JSON.stringify(body),
})
const text = (bytes: Uint8Array) => new TextDecoder().decode(bytes)

/** Each client reaches its target only through the OHTTP fetch it was given. */
async function throughRelay(target: Target) {
  const seen: BhttpRequest[] = []
  const relay = await fakeRelay((request) => {
    seen.push(request)
    return target(request)
  })
  const fetchImpl = createOhttpFetch({
    relayUrl: "https://relay.example/",
    gatewayOrigin: "https://gateway.example",
    ...relay,
  })
  return { fetchImpl, seen }
}

describe("clients that take a fetchImpl", () => {
  beforeEach(() => {
    vi.stubGlobal("fetch", () => Promise.reject(new Error("the global fetch was called")))
  })
  afterEach(() => vi.unstubAllGlobals())

  it("AccountServiceClient sends its reads and its posts through the injected fetch", async () => {
    const { fetchImpl, seen } = await throughRelay((request) =>
      request.path.startsWith("/domain/available")
        ? json({ status: "reserved" })
        : json({ nameHashes: [`0x${"ab".repeat(32)}`] }),
    )
    const client = new AccountServiceClient("https://acct.example", { testMode: true, fetchImpl })

    expect(await client.availableName(`0x${"cd".repeat(32)}`)).toBe("reserved")
    expect(await client.claimedNames({ timeoutMs: 5_000, keyId: "k" })).toEqual([
      `0x${"ab".repeat(32)}`,
    ])
    expect(seen.map((r) => [r.method, r.authority, r.path.split("?")[0]])).toEqual([
      ["GET", "acct.example", "/domain/available"],
      ["POST", "acct.example", "/domain/reservation"],
    ])
  })

  /** A read-only client whose relay answers each post with `post`, given the gateway behind it. */
  async function readsOver(
    target: Target,
    post: (n: number, gateway: typeof fetch) => typeof fetch,
  ) {
    const relay = await fakeRelay(target)
    const counted = { posts: 0 }
    const fetchImpl = createOhttpFetch({
      relayUrl: "https://relay.example/",
      gatewayOrigin: "https://gateway.example",
      keyConfigs: relay.keyConfigs,
      fetchImpl: (input, init) => post(counted.posts++, relay.fetchImpl)(input, init),
    })
    const client = new AccountServiceClient("https://acct.example", { readOnly: true, fetchImpl })
    return { client, counted }
  }

  it.each<[string, Target, (n: number, gateway: typeof fetch) => typeof fetch]>([
    [
      "a gateway's rate-limit refusal",
      () => ({ status: 429, headers: [[REFUSAL_FIELD, "?1"]] }),
      (_, gateway) => gateway,
    ],
    [
      "a relay's own 503",
      () => ({ status: 200 }),
      () => async () => new Response(null, { status: 503 }),
    ],
  ])("AccountServiceClient does not repeat a read after %s", async (_, target, post) => {
    const { client, counted } = await readsOver(target, post)

    await expect(client.availableName(`0x${"cd".repeat(32)}`)).rejects.toMatchObject({
      code: "ohttp.relayUnreachable",
    })
    expect(counted.posts).toBe(1)
  })

  it("AccountServiceClient repeats a read the relay could not carry", async () => {
    const { client, counted } = await readsOver(
      () => json({ status: "reserved" }),
      (n, gateway) => (n === 0 ? () => Promise.reject(new TypeError("network down")) : gateway),
    )

    expect(await client.availableName(`0x${"cd".repeat(32)}`)).toBe("reserved")
    expect(counted.posts).toBe(2)
  })

  it.each([
    ["the default base", undefined],
    ["a base with a trailing slash", "https://api.predicate.io/"],
  ])(
    "PredicateScreeningService on %s sends its attestation through the injected fetch",
    async (_, baseUrl) => {
      const { fetchImpl, seen } = await throughRelay(() => json({ is_compliant: true }))
      const screener = new PredicateScreeningService(
        { verificationHash: "x-managed-policy-abc", chain: "ethereum-sepolia", baseUrl },
        fetchImpl,
      )

      expect(await screener.screen("0xAaBb")).toEqual({ compliant: true })
      expect(seen).toHaveLength(1)
      expect(seen[0]).toMatchObject({ authority: "api.predicate.io", path: "/v2/attestation" })
      expect(JSON.parse(text(seen[0]!.content))).toMatchObject({ from: "0xAaBb" })
    },
  )

  it("PredicateScreeningService on a same-origin proxy base fails instead of screening", async () => {
    const { fetchImpl, seen } = await throughRelay(() => json({ is_compliant: true }))
    const screener = new PredicateScreeningService(
      { verificationHash: "x", chain: "ethereum-sepolia", baseUrl: "/svc/predicate" },
      fetchImpl,
    )

    await expect(screener.screen("0xAaBb")).rejects.toMatchObject({ code: "invariant" })
    expect(seen).toEqual([])
  })
})
