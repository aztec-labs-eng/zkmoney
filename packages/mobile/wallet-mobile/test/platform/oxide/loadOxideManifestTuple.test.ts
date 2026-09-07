/**
 * loadOxideManifestTuple — the single tuple seam all five direct mobile consumers
 * share. On mainnet it applies the strict prod gate and overlays the app-supplied
 * ensDomain / entryPoint (the prod.v4.json entry leaves them empty/zero); on every other network
 * it is a bare lenient extract with no overlay.
 */
import { afterEach, describe, expect, it, vi } from "vitest"
import { Network } from "@obsidion/sdk"
import { MAINNET_ENS_DOMAIN, MAINNET_ENTRY_POINT } from "@obsidion/core/constants"

const PROD_SHA = "c92f24e54e11222d5255e653d673851122cbbf04"
const ZERO_L1 = `0x${"0".repeat(40)}`
const PORTAL = "0x1E6142c98D83c8D14b09668d90583E940A646458"

// prod.v4.json-entry-shaped: sparse a1 block (accountFactory/entryPoint zero, ensDomain
// empty by design), every still-required field present + non-zero.
function prodManifest() {
  return {
    schemaVersion: "4",
    deployments: [
      {
        schemaVersion: "1",
        label: "v1",
        gitSha: PROD_SHA,
        deployedAt: "2026-07-13T20:24:20.754Z",
        updatedAt: "2026-07-13T20:24:20.754Z",
        portal: PORTAL,
        token: "0x6440f144b7e50D6a8439336510312d2F54beB01D",
        nameRegistry: "0xee17cff830cd8344d3908c2e07f1a57d9605efb6",
        accountFactory: ZERO_L1,
        entryPoint: ZERO_L1,
        ensDomain: "",
        depositFeeStore: "0x76186bfab616c3c7f5c8755456f5de0b85aa5601",
        resolverGatewayUrl: "https://d3nwk6ornhpukm.cloudfront.net/{sender}/{data}.json",
        pool: "0x55021D52991974d60cdee55CB009C1b9d36c515A",
        l2Token: "0x2fbdc2a4303c9855eb39b14091d57cee8575692925ffbac5c7e3e1b1e62a20c8",
        l2SipaBroadcaster: "0x087a42cac485b38d91202fe949fb2933f20185ba7a2fb1de860500379b1350c8",
        enclaveUrl: "http://3.238.62.98:8080/rpc",
        rollupVersion: "2934756905",
        chainId: "1",
      } as Record<string, unknown>,
    ],
  }
}

// staging-shaped: a1 block populated, exercised without the prod gate.
function testnetManifest() {
  const m = prodManifest()
  const entry = m.deployments[0]!
  entry.accountFactory = "0x00000000000000000000000000000000000000a2"
  entry.entryPoint = "0x00000000000000000000000000000000000000e7"
  entry.ensDomain = "oxidestaging.eth"
  entry.gitSha = "3e22bc848458039c94b406de93075581e00177e5"
  return m
}

async function loadWith(network: Network, manifest: unknown, ok = true) {
  vi.resetModules()
  vi.doMock("../../../src/config", () => ({
    NETWORK: network,
    getOxideEnvProfile: () => ({
      manifestUrl: "https://oxide.example/manifest.json",
      portal: PORTAL,
      expectedGitSha: PROD_SHA,
    }),
  }))
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => ({ ok, status: ok ? 200 : 500, json: async () => manifest })),
  )
  const { loadOxideManifestTuple } =
    await import("../../../src/platform/oxide/loadOxideManifestTuple")
  return loadOxideManifestTuple
}

afterEach(() => {
  vi.unstubAllGlobals()
  vi.doUnmock("../../../src/config")
  vi.resetModules()
})

describe("loadOxideManifestTuple — mainnet overlay", () => {
  it("overlays zk.money + the canonical entryPoint, passing every other field through", async () => {
    const load = await loadWith(Network.MAINNET, prodManifest())
    const tuple = await load()
    expect(tuple.ensDomain).toBe(MAINNET_ENS_DOMAIN)
    expect(tuple.ensDomain).toBe("zk.money")
    expect(tuple.entryPoint).toBe(MAINNET_ENTRY_POINT)
    expect(tuple.registry).toBe("0xee17cff830cd8344d3908c2e07f1a57d9605efb6")
    expect(tuple.portal).toBe(PORTAL)
    expect(tuple.pool).toBe("0x55021D52991974d60cdee55CB009C1b9d36c515A")
    // accountFactory parses even as the zero pre-ship placeholder; consumers demand non-zero.
    expect(tuple.accountFactory).toBe(ZERO_L1)
  })

  it("returns a frozen tuple", async () => {
    const load = await loadWith(Network.MAINNET, prodManifest())
    expect(Object.isFrozen(await load())).toBe(true)
  })

  it("throws from the gate before any overlay when a required field is missing", async () => {
    const m = prodManifest()
    delete m.deployments[0]!.nameRegistry
    const load = await loadWith(Network.MAINNET, m)
    await expect(load()).rejects.toThrow(/registry/)
  })

  it("throws on a non-ok manifest fetch", async () => {
    const load = await loadWith(Network.MAINNET, {}, false)
    await expect(load()).rejects.toThrow(/HTTP 500/)
  })
})

describe("loadOxideManifestTuple — non-mainnet unchanged", () => {
  it("does not overlay on testnet: ensDomain/entryPoint are the raw manifest values", async () => {
    const load = await loadWith(Network.TESTNET, testnetManifest())
    const tuple = await load()
    expect(tuple.ensDomain).toBe("oxidestaging.eth")
    expect(tuple.entryPoint).toBe("0x00000000000000000000000000000000000000e7")
  })
})
