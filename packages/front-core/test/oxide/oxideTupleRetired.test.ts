/**
 * `retiredRollupSources` must never cache a promise that can hang forever: a stalled fetch
 * would otherwise pin every later sign-in attempt on the same stuck promise.
 */
import { afterEach, describe, expect, it, vi } from "vitest"

const h = vi.hoisted(() => ({
  loadRetiredRollupSources: vi.fn(),
  loadOxideManifestTuple: vi.fn(),
}))
async function coreOxideMock(importOriginal: () => Promise<typeof import("@obsidion/core/oxide")>) {
  return {
    ...(await importOriginal()),
    loadRetiredRollupSources: h.loadRetiredRollupSources,
    loadOxideManifestTuple: h.loadOxideManifestTuple,
  }
}
vi.mock("@obsidion/core/oxide", coreOxideMock) // debt-check-ignore: copied from web-wallet's test/config/oxideTupleRetired.test.ts until convergence; createChainFacts takes no manifest-loader seam

import { Network } from "@obsidion/core/constants"
import {
  ASSET_TUPLE_TIMEOUT_MS,
  createChainFacts,
  type ChainFactsConfig,
} from "../../src/oxide/chainFacts"
import { chainDeps } from "./chainFactsDeps"

const CONFIG = {
  oxideProfile: { manifestUrl: "https://oxide.example/manifest.json", portal: "0xabc" },
  network: Network.TESTNET,
} as unknown as ChainFactsConfig

describe("retiredRollupSources", () => {
  const { retiredRollupSources } = createChainFacts(CONFIG, chainDeps())
  afterEach(() => {
    vi.useRealTimers()
    h.loadRetiredRollupSources.mockReset()
  })

  it("waits as long as a portal tuple fetch before rejecting a stalled fetch", async () => {
    vi.useFakeTimers()
    h.loadRetiredRollupSources.mockReturnValue(new Promise(() => {}))

    let error: unknown
    const settled = retiredRollupSources.read().catch((e: unknown) => {
      error = e
    })
    await vi.advanceTimersByTimeAsync(ASSET_TUPLE_TIMEOUT_MS - 1)
    expect(error).toBeUndefined()
    await vi.advanceTimersByTimeAsync(1)
    await settled
    expect(String(error)).toMatch(/timed out/)
  })

  it("retries on the next call instead of reusing the timed-out promise", async () => {
    vi.useFakeTimers()
    h.loadRetiredRollupSources.mockReturnValueOnce(new Promise(() => {}))
    const first = expect(retiredRollupSources.read()).rejects.toThrow(/timed out/)
    await vi.advanceTimersByTimeAsync(ASSET_TUPLE_TIMEOUT_MS)
    await first

    vi.useRealTimers()
    h.loadRetiredRollupSources.mockResolvedValueOnce([])
    await expect(retiredRollupSources.read()).resolves.toEqual([])
  })
})

describe("otherManifestSources", () => {
  const WITH_V5 = {
    ...CONFIG,
    oxideProfile: { ...CONFIG.oxideProfile, portal: "0xv6" },
    sourceRollups: [
      {
        manifestUrl: "https://oxide.example/staging.v4.json",
        pins: [{ portal: "0xv5" }],
      },
    ],
  } as unknown as ChainFactsConfig
  const { otherManifestSources } = createChainFacts(WITH_V5, chainDeps())

  afterEach(() => {
    vi.useRealTimers()
    h.loadOxideManifestTuple.mockReset()
  })

  it("retries a stalled manifest on the next call", async () => {
    vi.useFakeTimers()
    h.loadOxideManifestTuple.mockReturnValueOnce(new Promise(() => {}))
    const first = expect(otherManifestSources.read()).rejects.toThrow(/timed out/)
    await vi.advanceTimersByTimeAsync(ASSET_TUPLE_TIMEOUT_MS)
    await first

    vi.useRealTimers()
    h.loadOxideManifestTuple.mockResolvedValueOnce({ portal: "0xv5" })
    await expect(otherManifestSources.read()).resolves.toEqual([{ portal: "0xv5" }])
  })
})
