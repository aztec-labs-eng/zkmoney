// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { createPublicClient } from "viem"
import { privateKeyToAccount } from "viem/accounts"
import { createNode } from "@obsidion/sdk"
import {
  addressScreener,
  ccipRead,
  l1Transport,
  endpointFetch,
  nodeOptions,
  ohttpFetchOf,
  resolveBootConfig,
  type OhttpConfig,
  type WebWalletConfig,
} from "../../src/config/env"
import type { EndpointOverrides } from "../../src/config/endpointOverrides"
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

interface BootOptions {
  /** Merged into the live document's current version. */
  liveVersion?: Record<string, string>
  /** Added to the live document as an older version, before `liveVersion` applies. */
  olderVersion?: Record<string, string>
  env?: Record<string, string>
  bakedProfile?: unknown
  overrides?: EndpointOverrides
}

/** Boots on the testnet profile with `live` as its ohttp block and `pin` baked. */
async function boot(pin?: unknown, live?: unknown, options: BootOptions = {}) {
  setBakedOhttpPin(pin)
  const document = testnetProfile()
  if (options.olderVersion) {
    document.versions["0.0.0"] = { ...document.versions[document.current], ...options.olderVersion }
  }
  Object.assign(document.versions[document.current], options.liveVersion)
  try {
    const { config } = await resolveBootConfig({
      env: {
        VITE_NETWORK: "testnet",
        VITE_CONFIG_PROFILE_URL: "https://cdn.zk.money/profiles/v5/current.json",
        VITE_CONFIG_EXPECTED_PROFILE_ID: testnetProfile().profileId,
        ...options.env,
      },
      fetchImpl: serve({ ...document, ...(live ? { ohttp: live } : {}) }),
      readEndpointOverrides: () => options.overrides ?? {},
      bakedProfile: "bakedProfile" in options ? options.bakedProfile : testnetProfile(),
    })
    return config
  } finally {
    setBakedOhttpPin(undefined)
  }
}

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
  const NEXT = { name: "next", url: "https://next.example/", independent: false }
  const VENDOR_DOWN = { relayUrl: STANDIN, relayName: "standin", degraded: true }

  it.each<[string, unknown, Partial<OhttpConfig>, boolean]>([
    ["no block", undefined, {}, false],
    ["the pin itself", PIN, {}, false],
    ["a pick of the primary", { ...PIN, relay: "vendor" }, {}, false],
    ["a pick of the stand-in", { ...PIN, relay: "standin" }, VENDOR_DOWN, false],
    ["a rotated key list", { ...PIN, keyConfigs: "AAAA" }, {}, false],
    ["a relay the build lacks", { ...PIN, relays: [...PIN.relays, NEXT] }, {}, false],
    ["another gateway", { ...PIN, gatewayOrigin: "https://other.example" }, {}, true],
    [
      "another URL for the primary",
      { ...PIN, relays: [{ ...PIN.relays[0], url: "https://evil.example/" }, PIN.relays[1]] },
      {},
      true,
    ],
    [
      "the stand-in made independent, and picked",
      {
        ...PIN,
        relays: [PIN.relays[0], { ...PIN.relays[1], independent: true }],
        relay: "standin",
      },
      VENDOR_DOWN,
      true,
    ],
    [
      "a pick of a relay the build lacks",
      { ...PIN, relays: [...PIN.relays, NEXT], relay: "next" },
      {},
      true,
    ],
  ])("boots on the pin, given a live profile with %s", async (_, live, route, warns) => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {})
    try {
      const config = await boot(PIN, live)

      expect(config.ohttp).toEqual({ ...OHTTP, ...route })
      expect(config.ohttpFetch).toBeTypeOf("function")
      expect(warn.mock.calls.some(([m]) => String(m).endsWith("; ignored"))).toBe(warns)
    } finally {
      warn.mockRestore()
    }
  })

  it("refuses an invalid baked pin", async () => {
    await expect(boot({ ...PIN, relays: [] })).rejects.toMatchObject({ code: "config.invalid" })
  })

  const TAGGED = {
    nodeUrl: "https://node.example/u/7f3a",
    l1RpcUrl: "https://l1.example/?u=7f3a",
    accountServiceUrl: "https://account.example/u/7f3a",
  }
  const BAKED = {
    nodeUrl: "https://node.example",
    l1RpcUrl: "https://l1.example",
    accountServiceUrl: "https://account.example",
  }

  const BUILD = {
    VITE_NODE_URL: "https://build-node.example",
    VITE_L1_RPC_URL: "https://build-l1.example",
  }

  const FROM_BUILD = { ...BAKED, nodeUrl: BUILD.VITE_NODE_URL, l1RpcUrl: BUILD.VITE_L1_RPC_URL }

  // An older version is a source rollup only while it is not on the node the wallet reads.
  it.each([
    ["ignores", "a pinned build", PIN, {}, BAKED.nodeUrl, BAKED, 3, []],
    [
      "ignores, warning only of the account service,",
      "a pinned build whose node and L1 come from the build",
      PIN,
      BUILD,
      BAKED.nodeUrl,
      FROM_BUILD,
      1,
      [BAKED.nodeUrl],
    ],
    [
      "ignores, warning only of the account service,",
      "a pinned build with an older version on the build's node",
      PIN,
      BUILD,
      BUILD.VITE_NODE_URL,
      FROM_BUILD,
      1,
      [],
    ],
    ["honors", "a build with no pin", undefined, {}, BAKED.nodeUrl, TAGGED, 0, [BAKED.nodeUrl]],
  ])(
    "%s the live profile's OHTTP target URLs on %s",
    async (_, __, pin, env, olderNode, expected, warnings, sources) => {
      const warn = vi.spyOn(console, "warn").mockImplementation(() => {})
      try {
        const config = await boot(pin, undefined, {
          liveVersion: TAGGED,
          olderVersion: { nodeUrl: olderNode },
          env,
        })

        expect({
          nodeUrl: config.nodeUrl,
          l1RpcUrl: config.l1RpcUrl,
          accountServiceUrl: config.accountServiceUrl,
        }).toEqual(expected)
        expect((config.sourceRollups ?? []).map((source) => source.nodeUrl)).toEqual(sources)
        expect(warn.mock.calls.filter(([m]) => String(m).endsWith("; ignored"))).toHaveLength(
          warnings,
        )
      } finally {
        warn.mockRestore()
      }
    },
  )

  it("keeps a node set in Settings, direct, on a pinned build", async () => {
    const node = "https://my-node.example/"
    const config = await boot(PIN, undefined, { overrides: { node } })

    expect(config.nodeUrl).toBe(node)
    expect(endpointFetch(config, "node")).toBeUndefined()
    expect(endpointFetch(config, "l1Rpc")).toBe(config.ohttpFetch)
  })

  it.each([
    ["no baked profile", undefined],
    ["a baked profile of another id", { ...testnetProfile(), profileId: "other-v5" }],
  ])("refuses a pinned build with %s", async (_, bakedProfile) => {
    await expect(boot(PIN, undefined, { bakedProfile })).rejects.toMatchObject({
      code: "config.invalid",
    })
  })

  describe("the build's API keys", () => {
    const KEYED = {
      VITE_NODE_API_KEY: "node-key",
      VITE_PREDICATE_API_KEY: "predicate-key",
      VITE_PREDICATE_VERIFICATION_HASH: "hash",
      VITE_PREDICATE_CHAIN: "ethereum-sepolia",
    }

    it("are dropped on a pinned build, whose gateway injects them", async () => {
      const unpinned = await boot(undefined, undefined, { env: KEYED })
      const pinned = await boot(PIN, undefined, { env: KEYED })

      expect([unpinned.nodeApiKey, unpinned.predicate?.apiKey]).toEqual([
        "node-key",
        "predicate-key",
      ])
      expect([pinned.nodeApiKey, pinned.predicate?.apiKey]).toEqual([undefined, undefined])
      expect(pinned.predicate?.verificationHash).toBe("hash")
    })

    it("leave the v5 archive node only its own key on a pinned build", async () => {
      const fallback = await boot(PIN, undefined, { env: KEYED })
      const own = await boot(PIN, undefined, {
        env: { ...KEYED, VITE_V5_ARCHIVE_NODE_API_KEY: "archive-key" },
      })

      expect(fallback.sourceRollupApiKey).toBeUndefined()
      expect(own.sourceRollupApiKey).toBe("archive-key")
    })

    it("keep a Settings key with the custom node it was saved beside", async () => {
      const node = "https://my-node.example/"
      const config = await boot(PIN, undefined, {
        env: KEYED,
        overrides: { node, nodeApiKey: "user-key" },
      })

      expect(config.nodeApiKey).toBe("user-key")
      expect(endpointFetch(config, "node")).toBeUndefined()
    })
  })

  it("goes direct, whatever the profile names, on a build with no pin", async () => {
    const config = await boot(undefined, { ...PIN, relay: "standin" })

    expect(config.ohttp).toBeUndefined()
    expect(config.ohttpFetch).toBeUndefined()
  })
})
