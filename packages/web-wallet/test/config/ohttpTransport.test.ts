// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { createPublicClient } from "viem"
import { privateKeyToAccount } from "viem/accounts"
import { createNode } from "@obsidion/sdk"
import {
  addressScreener,
  ccipRead,
  l1Transport,
  nodeOptions,
  ohttpFetchOf,
  resolveBootConfig,
  type OhttpConfig,
  type WebWalletConfig,
} from "../../src/config/env"
import { errorMessage } from "../../src/errors/catalog"
import copy from "../../src/errors/catalog.copy"
import { boundNameGrantOwner } from "../../src/features/onboarding/recoveryProbes"
import { setBakedOhttpPin } from "../fixtures/bakedConfigProfile"
import { serve, testnetProfile } from "../fixtures/sandboxProfile"

const RELAY = "https://relay.example/gateway"

/** One P-256 key config whose public key is the curve's generator: valid, and no one's key. */
const KEY_CONFIGS = Uint8Array.from(
  (
    "004a" +
    "01" +
    "0010" +
    "04" +
    "6b17d1f2e12c4247f8bce6e563a440f277037d812deb33a0f4a13945d898c296" +
    "4fe342e2fe1a7f9b8ee7eb4a7c0f9e162bce33576b315ececbb6406837bf51f5" +
    "0004" +
    "0001" +
    "0001"
  )
    .match(/../g)!
    .map((byte) => parseInt(byte, 16)),
)

const STANDIN = "https://standin.zk.example/relay"

const PIN = {
  gatewayOrigin: "https://gateway.example",
  keyConfigs: btoa(String.fromCharCode(...KEY_CONFIGS)),
  relays: [
    { name: "vendor", url: RELAY, independent: true },
    { name: "standin", url: STANDIN, independent: false },
  ],
}

const OHTTP: OhttpConfig = {
  relayUrl: RELAY,
  gatewayOrigin: PIN.gatewayOrigin,
  keyConfigs: KEY_CONFIGS,
  relayName: "vendor",
  degraded: false,
}

/** Boots on the testnet profile carrying `live` as its ohttp block, with `pin` as the build's. */
const boot = async (pin?: unknown, live?: unknown) =>
  (
    await resolveBootConfig({
      env: {
        VITE_NETWORK: "testnet",
        VITE_CONFIG_PROFILE_URL: "https://cdn.zk.money/profiles/v5/current.json",
        VITE_CONFIG_EXPECTED_PROFILE_ID: testnetProfile().profileId,
      },
      fetchImpl: serve({ ...testnetProfile(), ...(live ? { ohttp: live } : {}) }),
      readEndpointOverrides: () => ({}),
      ohttpPin: pin,
    })
  ).config

/** Answers each JSON-RPC call in a batch: block 42, hex for an L1 node, a number for an Aztec one. */
async function answer(request: Request) {
  const body = (await request.json()) as { id: number } | { id: number }[]
  const result = request.url.startsWith("https://l1.") ? "0x2a" : 42
  const reply = (call: { id: number }) => ({ jsonrpc: "2.0", id: call.id, result })
  return Response.json(Array.isArray(body) ? body.map(reply) : reply(body))
}

/** Stands in for the page's OHTTP fetch. */
function recordingFetch(reply: (request: Request) => Promise<Response> = answer) {
  const urls: string[] = []
  const fetchImpl: typeof fetch = async (input, init) => {
    const request = new Request(input, init)
    urls.push(request.url)
    return reply(request)
  }
  return { fetchImpl, urls }
}

/** A booted config with `fetchImpl` as its OHTTP fetch; `custom` endpoints as set in Settings. */
async function overOhttp(fetchImpl: typeof fetch, custom = false): Promise<WebWalletConfig> {
  const config = await boot()
  const endpoint = custom
    ? ({ source: "settings", isDefault: false } as const)
    : config.endpoints.node
  return {
    ...config,
    endpoints: { ...config.endpoints, node: endpoint, l1Rpc: endpoint },
    ohttp: OHTTP,
    ohttpFetch: fetchImpl,
  }
}

describe("the page's OHTTP fetch", () => {
  const direct: { url: string; type: string | null }[] = []
  beforeEach(() => {
    direct.length = 0
    vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
      const request = new Request(input, init)
      direct.push({ url: request.url, type: request.headers.get("content-type") })
      return request.url === RELAY ? new Response("down", { status: 503 }) : answer(request)
    })
  })
  afterEach(() => vi.unstubAllGlobals())

  it("is built at boot from the build's relay, and its failures show the relay's copy", async () => {
    const config = await boot(PIN)

    const error = await createNode(
      config.nodeUrl,
      config.nodeApiKey,
      undefined,
      nodeOptions(config),
    )
      .getBlockNumber()
      .catch((e: unknown) => e)

    expect(direct).toEqual([{ url: RELAY, type: "message/ohttp-req" }])
    expect(errorMessage(error)).toBe(copy["ohttp.relayUnreachable"])
  })

  it("refuses a key list with no usable key at boot", async () => {
    await expect(boot({ ...PIN, keyConfigs: "AAAA" })).rejects.toMatchObject({
      code: "config.invalid",
    })
  })

  it("carries the default node, L1 RPC, account service and CCIP-read", async () => {
    const relay = recordingFetch(async (request) =>
      request.url.includes("/domain/available")
        ? Response.json({ status: "available", grantBound: true, grantValid: true })
        : request.url.startsWith("https://gateway.test")
        ? Response.json({ data: "0x2a" })
        : answer(request),
    )
    const config = await overOhttp(relay.fetchImpl)
    const sender = "0x0000000000000000000000000000000000000001"

    await createPublicClient({ transport: l1Transport(config) }).getBlockNumber()
    await createNode(
      config.nodeUrl,
      config.nodeApiKey,
      undefined,
      nodeOptions(config),
    ).getBlockNumber()
    const bootstrap = privateKeyToAccount(`0x${"11".repeat(32)}`)
    await boundNameGrantOwner(`0x${"ab".repeat(32)}`, "grant", bootstrap, config)
    await ccipRead(config)!.request({ data: "0x12", sender, urls: ["https://gateway.test/x"] })

    expect(relay.urls.map((url) => new URL(url).origin)).toEqual([
      new URL(config.l1RpcUrl).origin,
      new URL(config.nodeUrl).origin,
      new URL(config.accountServiceUrl).origin,
      "https://gateway.test",
    ])
    expect(direct).toEqual([])
  })

  it("screens with Predicate's absolute base, never the same-origin proxy", async () => {
    const relay = recordingFetch(async () => Response.json({ is_compliant: true }))
    const config = await overOhttp(relay.fetchImpl)
    const predicate = {
      verificationHash: "x",
      chain: "ethereum-sepolia",
      baseUrl: "/svc/predicate",
    }

    await addressScreener({ ...config, predicate }).screen("0xAaBb")

    expect(relay.urls).toEqual(["https://api.predicate.io/v2/attestation"])
  })

  it("leaves endpoints the user set in Settings direct", async () => {
    const relay = recordingFetch()
    const config = await overOhttp(relay.fetchImpl, true)

    await createPublicClient({ transport: l1Transport(config) }).getBlockNumber()

    expect(nodeOptions(config)).toEqual({ fetchImpl: undefined })
    expect(relay.urls).toEqual([])
    expect(direct.map((d) => d.url)).toEqual([`${new URL(config.l1RpcUrl).origin}/`])
  })

  it("is absent, and every request direct, when the build names no relay", async () => {
    const config = await boot()

    expect(config.ohttpFetch).toBeUndefined()
    expect(ccipRead(config)).toBeUndefined()
    await createPublicClient({ transport: l1Transport(config) }).getBlockNumber()
    expect(direct.map((d) => d.url)).toEqual([`${new URL(config.l1RpcUrl).origin}/`])
  })

  it("refuses to go direct when the build names a relay but the page holds no fetch", async () => {
    const { ohttpFetch: _, ...config } = await overOhttp(recordingFetch().fetchImpl)

    for (const read of [ohttpFetchOf, nodeOptions, l1Transport, ccipRead, addressScreener]) {
      expect(() => read({ ...config, predicate: { verificationHash: "x", chain: "c" } })).toThrow(
        expect.objectContaining({ code: "invariant" }),
      )
    }
  })
})

describe("the build's OHTTP pin at boot", () => {
  afterEach(() => setBakedOhttpPin(undefined))

  it("applies on a boot that passes none", async () => {
    setBakedOhttpPin(PIN)
    const { ohttpFetch, ...config } = await resolveBootConfig({
      env: {
        VITE_NETWORK: "testnet",
        VITE_CONFIG_PROFILE_URL: "https://cdn.zk.money/profiles/v5/current.json",
        VITE_CONFIG_EXPECTED_PROFILE_ID: testnetProfile().profileId,
      },
      fetchImpl: serve(testnetProfile()),
      readEndpointOverrides: () => ({}),
    }).then((b) => b.config)

    expect(config.ohttp).toEqual(OHTTP)
    expect(ohttpFetch).toBeTypeOf("function")
  })

  it.each<[string, unknown, Partial<OhttpConfig>]>([
    ["no block", undefined, {}],
    ["the pin itself", PIN, {}],
    [
      "a pick of the stand-in",
      { ...PIN, relay: "standin" },
      { relayUrl: STANDIN, relayName: "standin", degraded: true },
    ],
    [
      "a rotated key list and a relay the build lacks",
      {
        ...PIN,
        keyConfigs: "AAAA",
        relays: [...PIN.relays, { name: "next", url: "https://next.example/", independent: true }],
      },
      {},
    ],
  ])("boots on the pin's keys, given a live profile with %s", async (_, live, route) => {
    expect((await boot(PIN, live)).ohttp).toEqual({ ...OHTTP, ...route })
  })

  it.each<[string, unknown]>([
    ["names another gateway", { ...PIN, gatewayOrigin: "https://other.example" }],
    [
      "gives a pinned relay another URL",
      { ...PIN, relays: [{ ...PIN.relays[0], url: "https://evil.example/" }, PIN.relays[1]] },
    ],
    [
      "makes the stand-in independent",
      { ...PIN, relays: [PIN.relays[0], { ...PIN.relays[1], independent: true }] },
    ],
    [
      "picks a relay the build lacks",
      {
        ...PIN,
        relays: [...PIN.relays, { name: "next", url: "https://next.example/", independent: true }],
        relay: "next",
      },
    ],
  ])("refuses a live profile that %s", async (_, live) => {
    await expect(boot(PIN, live)).rejects.toMatchObject({ code: "config.invalid" })
  })

  it("goes direct, whatever the profile names, on a build with no pin", async () => {
    const config = await boot(undefined, { ...PIN, relay: "standin" })

    expect(config.ohttp).toBeUndefined()
    expect(config.ohttpFetch).toBeUndefined()
  })
})
