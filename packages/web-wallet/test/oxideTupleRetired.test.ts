/**
 * `getRetiredRollupDeployments` must never cache a promise that can hang forever: a stalled fetch
 * would otherwise pin every later sign-in attempt on the same stuck promise, defeating the
 * best-effort fallback `loadOxideGenerations` relies on.
 */
import { afterEach, describe, expect, it, vi } from "vitest"

const h = vi.hoisted(() => ({
  loadRetiredRollupDeployments: vi.fn(),
}))
vi.mock("@obsidion/core/oxide", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@obsidion/core/oxide")>()),
  loadRetiredRollupDeployments: h.loadRetiredRollupDeployments,
}))

import { Network } from "@obsidion/core/constants"
import {
  ASSET_TUPLE_TIMEOUT_MS,
  getRetiredRollupDeployments,
} from "../src/config/oxideTuple"
import type { WebWalletConfig } from "../src/config/env"

const CONFIG = {
  oxideProfile: { manifestUrl: "https://oxide.example/manifest.json", portal: "0xabc" },
  network: Network.TESTNET,
} as unknown as WebWalletConfig

describe("getRetiredRollupDeployments", () => {
  afterEach(() => {
    vi.useRealTimers()
    h.loadRetiredRollupDeployments.mockReset()
  })

  it("rejects a stalled fetch after the timeout instead of hanging forever", async () => {
    vi.useFakeTimers()
    h.loadRetiredRollupDeployments.mockReturnValue(new Promise(() => {}))

    const settled = expect(getRetiredRollupDeployments(CONFIG)).rejects.toThrow(/timed out/)
    await vi.advanceTimersByTimeAsync(ASSET_TUPLE_TIMEOUT_MS)
    await settled
  })

  it("retries on the next call instead of reusing the timed-out promise", async () => {
    vi.useFakeTimers()
    h.loadRetiredRollupDeployments.mockReturnValueOnce(new Promise(() => {}))
    const first = expect(getRetiredRollupDeployments(CONFIG)).rejects.toThrow(/timed out/)
    await vi.advanceTimersByTimeAsync(ASSET_TUPLE_TIMEOUT_MS)
    await first

    vi.useRealTimers()
    h.loadRetiredRollupDeployments.mockResolvedValueOnce([])
    await expect(getRetiredRollupDeployments(CONFIG)).resolves.toEqual([])
  })
})
