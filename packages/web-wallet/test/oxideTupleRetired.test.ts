/**
 * `getRetiredRollupSources` must never cache a promise that can hang forever: a stalled fetch
 * would otherwise pin every later sign-in attempt on the same stuck promise, defeating the
 * best-effort fallback `loadOxideGenerations` relies on.
 */
import { afterEach, describe, expect, it, vi } from "vitest"

const h = vi.hoisted(() => ({
  loadRetiredRollupSources: vi.fn(),
}))
vi.mock("@obsidion/core/oxide", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@obsidion/core/oxide")>()),
  loadRetiredRollupSources: h.loadRetiredRollupSources,
}))

import { Network } from "@obsidion/core/constants"
import {
  ASSET_TUPLE_TIMEOUT_MS,
  RETIRED_ROLLUP_TIMEOUT_MS,
  getRetiredRollupSources,
} from "../src/config/oxideTuple"
import type { WebWalletConfig } from "../src/config/env"

const CONFIG = {
  oxideProfile: { manifestUrl: "https://oxide.example/manifest.json", portal: "0xabc" },
  network: Network.TESTNET,
} as unknown as WebWalletConfig

describe("getRetiredRollupSources", () => {
  afterEach(() => {
    vi.useRealTimers()
    h.loadRetiredRollupSources.mockReset()
  })

  it("rejects a stalled fetch after its own timeout, shorter than the asset tuple's", async () => {
    expect(RETIRED_ROLLUP_TIMEOUT_MS).toBeLessThan(ASSET_TUPLE_TIMEOUT_MS)

    vi.useFakeTimers()
    h.loadRetiredRollupSources.mockReturnValue(new Promise(() => {}))

    const settled = expect(getRetiredRollupSources(CONFIG)).rejects.toThrow(/timed out/)
    await vi.advanceTimersByTimeAsync(RETIRED_ROLLUP_TIMEOUT_MS)
    await settled
  })

  it("retries on the next call instead of reusing the timed-out promise", async () => {
    vi.useFakeTimers()
    h.loadRetiredRollupSources.mockReturnValueOnce(new Promise(() => {}))
    const first = expect(getRetiredRollupSources(CONFIG)).rejects.toThrow(/timed out/)
    await vi.advanceTimersByTimeAsync(RETIRED_ROLLUP_TIMEOUT_MS)
    await first

    vi.useRealTimers()
    h.loadRetiredRollupSources.mockResolvedValueOnce([])
    await expect(getRetiredRollupSources(CONFIG)).resolves.toEqual([])
  })
})
