/**
 * The mainnet tuple read feeds ClaimFPC's immutable constants, so it must run the strict prod
 * gate (schema + same-sha parity) — a lenient read here is how a wrong-cut manifest gets burned
 * into a live fee-payment contract.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { Network } from "@obsidion/core/constants"
import { loadOxideTupleForDeploy } from "../src/oxideEnv.js"

const SHA = "3e22bc848458039c94b406de93075581e00177e5"
const MANIFEST_URL = "http://oxide-manifest.test/manifest.json"

// A prod-shaped manifest: every field assertProdOxideTuple requires, well-formed and non-zero.
const prodManifest = () => ({
  schemaVersion: "2",
  shared: {
    token: "0x4cf7d9ef6ea6cbd3b008c9eb50bbe63b107b2d2e",
    registry: "0x239474855dff1eb58dca3ee877d599e3c6bd0bd2",
    depositFeeStore: "0x3333333333333333333333333333333333333333",
    resolverGatewayUrl: "https://resolver.oxide.example/gateway",
  },
  versions: {
    v4: {
      current: {
        version: "v4",
        gitSha: SHA,
        timestamp: "2026-06-30T14:36:14.825Z",
        portal: "0xe9431B5A348CF701f10a707c10F71d3A3b8fDB70",
        l2Token: "0x095dbd2ca68a79e98182f7fd9103d361361044df646999f20ca6523437fde0c3",
        enclaveUrl: "http://54.144.26.3:8080/rpc",
        rollupVersion: "4127419662",
        pool: "0x1111111111111111111111111111111111111111",
        l2SipaBroadcaster: "0x2222222222222222222222222222222222222222222222222222222222222222",
      },
    },
  },
})

// Token/portal only — passes the lenient extractor, fails the prod gate.
const leanManifest = () => {
  const manifest = prodManifest() as Record<string, any>
  manifest.shared = { token: manifest.shared.token }
  delete manifest.versions.v4.current.pool
  delete manifest.versions.v4.current.l2SipaBroadcaster
  return manifest
}

const fetchStub = vi.fn()
const load = (network: Network) => loadOxideTupleForDeploy(network, "/nonexistent/sandbox.json")

beforeEach(() => {
  delete process.env.OXIDE_EXPECTED_GIT_SHA
  process.env.OXIDE_MANIFEST_URL = MANIFEST_URL
  process.env.OXIDE_VERSION = "v4"
  fetchStub.mockReset()
  fetchStub.mockResolvedValue({ ok: true, json: async () => prodManifest() })
  vi.stubGlobal("fetch", fetchStub)
})

afterEach(() => {
  vi.unstubAllGlobals()
  delete process.env.OXIDE_MANIFEST_URL
  delete process.env.OXIDE_VERSION
  delete process.env.OXIDE_EXPECTED_GIT_SHA
})

describe("loadOxideTupleForDeploy on mainnet", () => {
  it("requires OXIDE_EXPECTED_GIT_SHA before touching the network", async () => {
    await expect(load(Network.MAINNET)).rejects.toThrow(/OXIDE_EXPECTED_GIT_SHA/)
    expect(fetchStub).not.toHaveBeenCalled()
  })

  it("returns the tuple when the manifest passes the prod gate and the sha matches", async () => {
    process.env.OXIDE_EXPECTED_GIT_SHA = SHA
    const { tuple, manifestUrl, stack } = await load(Network.MAINNET)
    expect(tuple.registry).toBe("0x239474855dff1eb58dca3ee877d599e3c6bd0bd2")
    expect(manifestUrl).toBe(MANIFEST_URL)
    expect(stack).toBe("v4")
  })

  it("rejects a manifest whose gitSha differs from the expected one", async () => {
    process.env.OXIDE_EXPECTED_GIT_SHA = "f".repeat(40)
    await expect(load(Network.MAINNET)).rejects.toThrow(/gitSha/)
  })

  it("rejects a manifest that fails the prod schema", async () => {
    process.env.OXIDE_EXPECTED_GIT_SHA = SHA
    fetchStub.mockResolvedValue({ ok: true, json: async () => leanManifest() })
    await expect(load(Network.MAINNET)).rejects.toThrow(/registry/)
  })
})

describe("loadOxideTupleForDeploy off mainnet", () => {
  it("keeps the lenient read: a lean manifest resolves and no sha is required", async () => {
    fetchStub.mockResolvedValue({ ok: true, json: async () => leanManifest() })
    const { tuple } = await load(Network.TESTNET)
    expect(tuple.token).toBe("0x4cf7d9ef6ea6cbd3b008c9eb50bbe63b107b2d2e")
  })
})
