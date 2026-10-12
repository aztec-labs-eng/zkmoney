/**
 * `getRetiredRollupSources` must never cache a promise that can hang forever: a stalled fetch
 * would otherwise pin every later sign-in attempt on the same stuck promise, defeating the
 * best-effort fallback `loadOxideGenerations` relies on.
 */
import { afterEach, describe, expect, it, vi } from "vitest"

const h = vi.hoisted(() => ({
  loadOxideManifestWithRetiredSources: vi.fn(),
}))
vi.mock("@obsidion/core/oxide", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@obsidion/core/oxide")>()),
  loadOxideManifestWithRetiredSources: h.loadOxideManifestWithRetiredSources,
}))

import { Network } from "@obsidion/core/constants"
import {
  ASSET_TUPLE_TIMEOUT_MS,
  RETIRED_ROLLUP_TIMEOUT_MS,
  getRetiredRollupSources,
} from "../src/config/oxideTuple"
import type { WebWalletConfig } from "../src/config/env"

/** A fresh manifestUrl per test, so one test's cache entry never leaks into the next. */
let configCounter = 0
function freshConfig(): WebWalletConfig {
  configCounter += 1
  return {
    oxideProfile: {
      manifestUrl: `https://oxide.example/manifest-${configCounter}.json`,
      portal: "0xabc",
    },
    network: Network.TESTNET,
  } as unknown as WebWalletConfig
}

describe("getRetiredRollupSources", () => {
  afterEach(() => {
    vi.useRealTimers()
    h.loadOxideManifestWithRetiredSources.mockReset()
  })

  it("rejects a stalled fetch after its own timeout, shorter than the asset tuple's", async () => {
    expect(RETIRED_ROLLUP_TIMEOUT_MS).toBeLessThan(ASSET_TUPLE_TIMEOUT_MS)

    vi.useFakeTimers()
    h.loadOxideManifestWithRetiredSources.mockReturnValue(new Promise(() => {}))

    const settled = expect(getRetiredRollupSources(freshConfig())).rejects.toThrow(/timed out/)
    await vi.advanceTimersByTimeAsync(RETIRED_ROLLUP_TIMEOUT_MS)
    await settled
  })

  it("retries on the next call once the shared manifest fetch itself settles, instead of reusing it", async () => {
    const config = freshConfig()
    h.loadOxideManifestWithRetiredSources.mockRejectedValueOnce(new Error("manifest fetch failed"))
    await expect(getRetiredRollupSources(config)).rejects.toThrow("manifest fetch failed")

    h.loadOxideManifestWithRetiredSources.mockResolvedValueOnce({
      tuple: {} as never,
      retired: { ok: true, sources: [] },
    })
    await expect(getRetiredRollupSources(config)).resolves.toEqual([])
  })

  it("fetches the manifest again after a retired-sources failure, instead of caching it as empty", async () => {
    const config = freshConfig()
    h.loadOxideManifestWithRetiredSources.mockResolvedValueOnce({
      tuple: {} as never,
      retired: { ok: false, error: new Error("malformed retired sibling") },
    })
    await expect(getRetiredRollupSources(config)).rejects.toThrow("malformed retired sibling")

    const sources = [{ rollupVersion: "6" }] as never
    h.loadOxideManifestWithRetiredSources.mockResolvedValueOnce({
      tuple: {} as never,
      retired: { ok: true, sources },
    })
    await expect(getRetiredRollupSources(config)).resolves.toBe(sources)
    expect(h.loadOxideManifestWithRetiredSources).toHaveBeenCalledTimes(2)
  })
})
