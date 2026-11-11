// @vitest-environment node
/**
 * The privacy harness's fast half: a wallet booted on a build that pins OHTTP, its data-plane clients composed as the
 * page composes them, and every request they put on the wire recorded. The Playwright privacy spec
 * (e2e/preflight/ohttp-egress.privacy.ts) is the authority over a whole flow; this pins the composition.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { createPublicClient } from "viem"
import { privateKeyToAccount } from "viem/accounts"
import {
  MEDIA_TYPE_REQUEST,
  MEDIA_TYPE_RESPONSE,
  decapsulateRequest,
  decodeRequest,
  encodeResponse,
  generateGatewayKey,
  serializeKeyConfigs,
  type GatewayKey,
} from "@obsidion/ohttp"
import { createNode } from "@obsidion/sdk"
import {
  addressScreener,
  ccipRead,
  l1Transport,
  nodeOptions,
  resolveBootConfig,
  type WebWalletConfig,
} from "../../src/config/env"
import type { EndpointOverrides } from "../../src/config/endpointOverrides"
import {
  boundNameGrantOwner,
  reservedNameHashes,
} from "../../src/features/onboarding/recoveryProbes"
import { setBakedOhttpPin } from "../fixtures/bakedConfigProfile"
import { serve, testnetProfile } from "../fixtures/sandboxProfile"

const RELAY = "https://relay.example/"
const RESOLVER = "https://resolver.example"
const PREDICATE = "https://api.predicate.io"
const CUSTOM_NODE = "https://my-node.example/"
const CUSTOM_L1 = "https://my-l1.example/"

/** What each target answers: a JSON-RPC result, the account service's name check, Predicate, a CCIP-read. */
async function target(request: Request): Promise<Response> {
  const url = new URL(request.url)
  if (url.pathname === "/domain/reservation") return Response.json({ nameHashes: [] })
  if (url.pathname.startsWith("/domain/available")) {
    return Response.json({ status: "available", grantBound: true, grantValid: true })
  }
  if (url.origin === PREDICATE) return Response.json({ is_compliant: true })
  if (url.origin === RESOLVER) return Response.json({ data: "0x2a" })
  const body = (await request.json()) as { id: number } | { id: number }[]
  const result = request.url.startsWith("https://l1.") || url.href === CUSTOM_L1 ? "0x2a" : 42
  const reply = (call: { id: number }) => ({ jsonrpc: "2.0", id: call.id, result })
  return Response.json(Array.isArray(body) ? body.map(reply) : reply(body))
}

/** The network: the relay opens each request with the gateway's key and asks `target`; anything else is direct. */
function network(key: GatewayKey) {
  const wire: { url: string; type: string | null }[] = []
  const relayed: string[] = []
  const fetchImpl = async (input: RequestInfo | URL, init?: RequestInit) => {
    const request = new Request(input, init)
    wire.push({ url: request.url, type: request.headers.get("content-type") })
    if (request.url !== RELAY) return target(request)
    const opened = await decapsulateRequest([key], new Uint8Array(await request.arrayBuffer()))
    const inner = decodeRequest(opened.request)
    const url = `${inner.scheme}://${inner.authority}${inner.path}`
    relayed.push(url)
    const answer = await target(
      new Request(url, {
        method: inner.method,
        headers: inner.headers.map(([name, value]) => [name, value] as [string, string]),
        body: inner.method === "GET" ? undefined : inner.content,
      }),
    )
    const sealed = await opened.sealResponse(
      encodeResponse({
        status: answer.status,
        headers: [["content-type", "application/json"]],
        content: new Uint8Array(await answer.arrayBuffer()),
        trailers: [],
      }),
    )
    return new Response(sealed, { headers: { "content-type": MEDIA_TYPE_RESPONSE } })
  }
  return { fetchImpl, wire, relayed }
}

async function bootPinned(key: GatewayKey, overrides: EndpointOverrides = {}) {
  setBakedOhttpPin({
    gatewayOrigin: "https://gateway.example",
    keyConfigs: btoa(String.fromCharCode(...serializeKeyConfigs([key.config]))),
    relays: [{ name: "vendor", url: RELAY, independent: true }],
  })
  try {
    const { config } = await resolveBootConfig({
      env: {
        VITE_NETWORK: "testnet",
        VITE_CONFIG_PROFILE_URL: "https://cdn.zk.money/profiles/v5/current.json",
        VITE_CONFIG_EXPECTED_PROFILE_ID: testnetProfile().profileId,
        VITE_PREDICATE_VERIFICATION_HASH: "hash",
        VITE_PREDICATE_CHAIN: "ethereum-sepolia",
      },
      fetchImpl: serve(testnetProfile()),
      readEndpointOverrides: () => overrides,
      bakedProfile: testnetProfile(),
    })
    return config
  } finally {
    setBakedOhttpPin(undefined)
  }
}

/**
 * One client of each kind the page composes, each making one call; for the account service, a read-only and a
 * bootstrap-signed one. Its other call sites are left to the Playwright spec.
 */
async function useEveryClient(config: WebWalletConfig) {
  await createNode(
    config.nodeUrl,
    config.nodeApiKey,
    undefined,
    nodeOptions(config),
  ).getBlockNumber()
  await createPublicClient({ transport: l1Transport(config) }).getBlockNumber()
  await boundNameGrantOwner(
    `0x${"ab".repeat(32)}`,
    "grant",
    privateKeyToAccount(`0x${"11".repeat(32)}`),
    config,
  )
  await reservedNameHashes(privateKeyToAccount(`0x${"22".repeat(32)}`), config)
  await addressScreener(config).screen("0x00000000000000000000000000000000000000aa")
  await ccipRead(config)!.request({
    data: "0x12",
    sender: "0x0000000000000000000000000000000000000001",
    urls: [`${RESOLVER}/{sender}/{data}.json`],
  })
}

const origins = (urls: string[]) => [...new Set(urls.map((url) => new URL(url).origin))].sort()

describe("a wallet on a build that pins OHTTP", () => {
  let key: GatewayKey
  let net: ReturnType<typeof network>
  beforeEach(async () => {
    key = await generateGatewayKey(1)
    net = network(key)
    vi.stubGlobal("fetch", net.fetchImpl)
  })
  afterEach(() => vi.unstubAllGlobals())

  it("sends every data-plane request to the relay, sealed, and nothing direct", async () => {
    const config = await bootPinned(key)

    await useEveryClient(config)

    expect(net.wire.filter((r) => r.url !== RELAY || r.type !== MEDIA_TYPE_REQUEST)).toEqual([])
    expect(origins(net.relayed)).toEqual(
      origins([config.nodeUrl, config.l1RpcUrl, config.accountServiceUrl, PREDICATE, RESOLVER]),
    )
  })

  it("sends a node and an L1 RPC set in Settings direct, and the rest through the relay", async () => {
    const config = await bootPinned(key, { node: CUSTOM_NODE, l1Rpc: CUSTOM_L1 })

    await useEveryClient(config)

    expect(origins(net.wire.filter((r) => r.url !== RELAY).map((r) => r.url))).toEqual(
      origins([CUSTOM_NODE, CUSTOM_L1]),
    )
    expect(origins(net.relayed)).toEqual(origins([config.accountServiceUrl, PREDICATE, RESOLVER]))
  })
})
