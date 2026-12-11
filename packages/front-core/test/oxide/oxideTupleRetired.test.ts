/**
 * A read of the manifest must never wait on a fetch that can hang forever: a stalled fetch fails
 * the reads that share it once a portal tuple fetch would have, and the next read fetches again,
 * so it never pins every later sign-in attempt on the same stuck request.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { Network } from "@obsidion/core/constants"
import {
  ASSET_TUPLE_TIMEOUT_MS,
  createChainFacts,
  type ChainFactsConfig,
} from "../../src/oxide/chainFacts"
import { chainDeps } from "./chainFactsDeps"

const portal = (n: number) => `0x${n.toString(16).padStart(40, "0")}`
const manifest = (n: number) => ({
  schemaVersion: "5",
  deployments: [
    {
      label: `v${n}`,
      updatedAt: "2026-10-20T00:00:00Z",
      deployedAt: "2026-10-01T00:00:00Z",
      enclaveUrl: "https://fleet.example/rpc",
      rollupVersion: String(n),
      chainId: "11155111",
      bridges: [{ portal: portal(n), l2Token: `0x${"0".repeat(63)}${n}`, token: portal(0xda) }],
    },
  ],
})

const CONFIG = {
  oxideProfile: { manifestUrl: "https://oxide.example/manifest.json", portal: portal(6) },
  network: Network.TESTNET,
} as unknown as ChainFactsConfig

const fetchMock = vi.fn<(url: string) => Promise<Response>>()
const stall = () => fetchMock.mockReturnValueOnce(new Promise(() => {}))
const serve = (doc: unknown) => fetchMock.mockResolvedValueOnce(new Response(JSON.stringify(doc)))

beforeEach(() => {
  fetchMock.mockReset()
  vi.stubGlobal("fetch", fetchMock)
})
afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

describe("retiredRollupSources", () => {
  it("waits as long as a portal tuple fetch before rejecting a stalled fetch", async () => {
    vi.useFakeTimers()
    stall()
    const { retiredRollupSources } = createChainFacts(CONFIG, chainDeps())

    let error: unknown
    const settled = retiredRollupSources.read().catch((e: unknown) => {
      error = e
    })
    await vi.advanceTimersByTimeAsync(ASSET_TUPLE_TIMEOUT_MS - 1)
    expect(error).toBeUndefined()
    await vi.advanceTimersByTimeAsync(1)
    await settled
    // eslint-disable-next-line no-restricted-syntax -- ZKM-1712
    expect(String(error)).toMatch(/timed out/)
  })

  it("retries on the next call instead of reusing the timed-out fetch", async () => {
    vi.useFakeTimers()
    stall()
    const { retiredRollupSources } = createChainFacts(CONFIG, chainDeps())
    // eslint-disable-next-line no-restricted-syntax -- ZKM-1712
    const first = expect(retiredRollupSources.read()).rejects.toThrow(/timed out/)
    await vi.advanceTimersByTimeAsync(ASSET_TUPLE_TIMEOUT_MS)
    await first

    vi.useRealTimers()
    serve(manifest(6))
    await expect(retiredRollupSources.read()).resolves.toEqual([])
  })
})

describe("otherManifestSources", () => {
  const WITH_V5 = {
    ...CONFIG,
    sourceRollups: [
      { manifestUrl: "https://oxide.example/staging.v4.json", pins: [{ portal: portal(5) }] },
    ],
  } as unknown as ChainFactsConfig

  it("retries a stalled manifest on the next call", async () => {
    vi.useFakeTimers()
    stall()
    const { otherManifestSources } = createChainFacts(WITH_V5, chainDeps())
    // eslint-disable-next-line no-restricted-syntax -- ZKM-1712
    const first = expect(otherManifestSources.read()).rejects.toThrow(/timed out/)
    await vi.advanceTimersByTimeAsync(ASSET_TUPLE_TIMEOUT_MS)
    await first

    vi.useRealTimers()
    serve(manifest(5))
    expect((await otherManifestSources.read()).map((source) => source.portal)).toEqual([portal(5)])
  })
})
