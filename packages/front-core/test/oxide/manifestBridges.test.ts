/**
 * The bridge list the token-first lookup reads: a list missing another manifest's bridges is not kept, and a token
 * the kept list lacks is looked up in a fresh fetch.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { Network } from "@obsidion/core/constants"
import { createChainFacts, type ChainFactsConfig } from "../../src/oxide/chainFacts"
import { chainDeps } from "./chainFactsDeps"

const MANIFEST_URL = "https://oxide.example/manifest.json"
const V5_URL = "https://oxide.example/v5.json"
const token = (n: number) => `0x${n.toString(16).padStart(64, "0")}`
const portal = (n: number) => `0x${n.toString(16).padStart(40, "0")}`

const bridge = (n: number) => ({ portal: portal(n), l2Token: token(n), token: portal(0xda) })
const manifest = (...bridges: ReturnType<typeof bridge>[]) => ({
  schemaVersion: "5",
  deployments: [
    {
      label: "v6",
      updatedAt: "2026-10-20T00:00:00Z",
      deployedAt: "2026-10-01T00:00:00Z",
      enclaveUrl: "https://fleet.example/rpc",
      rollupVersion: "1",
      chainId: "11155111",
      bridges,
    },
  ],
})

const reads = (sourceRollups: unknown[] = [], pin = portal(1)) =>
  createChainFacts(
    {
      oxideProfile: { manifestUrl: MANIFEST_URL, portal: pin },
      network: Network.TESTNET,
      sourceRollups,
    } as unknown as ChainFactsConfig,
    chainDeps(),
  )

let served: unknown
let servedV5: unknown
const fetchMock = vi.fn(async (url: string) =>
  url === V5_URL && servedV5 === undefined
    ? new Response(null, { status: 503 })
    : new Response(JSON.stringify(url === V5_URL ? servedV5 : served)),
)

beforeEach(() => {
  vi.stubGlobal("fetch", fetchMock)
  fetchMock.mockClear()
  servedV5 = undefined
})
afterEach(() => vi.unstubAllGlobals())

describe("manifestBridges", () => {
  it("keeps a complete list for the profile", async () => {
    served = manifest(bridge(1))
    const { manifestBridges } = reads()
    expect((await manifestBridges.read()).map((b) => b.l2Token)).toEqual([token(1)])
    await manifestBridges.read()
    expect(fetchMock).toHaveBeenCalledTimes(1)
  })

  it("does not keep a list missing another manifest's bridges", async () => {
    served = manifest(bridge(1))
    const { manifestBridges } = reads(
      [{ manifestUrl: V5_URL, pins: [{ portal: portal(5) }] }],
      portal(2),
    )
    expect((await manifestBridges.read()).map((b) => b.l2Token)).toEqual([token(1)])
    servedV5 = manifest(bridge(5))
    expect((await manifestBridges.read()).map((b) => b.l2Token)).toEqual([1, 5].map(token))
  })

  it("logs another manifest's failed read as its own Queries', never the list's", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {})
    warn.mockClear()
    served = manifest(bridge(1))
    const { manifestBridges } = reads(
      [{ manifestUrl: V5_URL, pins: [{ portal: portal(5) }] }],
      portal(2),
    )
    await manifestBridges.read()
    expect(warn.mock.calls.map(([label]) => label)).toEqual([
      // eslint-disable-next-line no-restricted-syntax -- ZKM-1712
      `[query] oxideManifest:[${JSON.stringify(V5_URL)}] failed:`,
      // eslint-disable-next-line no-restricted-syntax -- ZKM-1712
      "[query] otherManifestSources failed:",
    ])
    warn.mockRestore()
  })
})

describe("bridgeOfToken", () => {
  it("finds a bridge added since the list was fetched", async () => {
    const pinned = reads()
    served = manifest(bridge(1))
    await pinned.manifestBridges.read()
    served = manifest(bridge(1), bridge(2))
    expect((await pinned.bridgeOfToken(token(2)).read()).portal).toBe(portal(2))
  })

  it("names a token no manifest lists", async () => {
    served = manifest(bridge(1))
    await expect(reads().bridgeOfToken(token(9)).read()).rejects.toThrow(
      // eslint-disable-next-line no-restricted-syntax -- ZKM-1712
      `No oxide bridge lists the token ${token(9)}`,
    )
  })
})
