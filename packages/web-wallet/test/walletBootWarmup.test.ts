/**
 * The wallet chunk starts what the boot will wait on as soon as it runs: the fresh-origin check,
 * and bb.js's wasm, the PXE's largest download, except where no PXE boots on its own.
 */
import { afterEach, describe, expect, it, vi } from "vitest"

const h = vi.hoisted(() => ({
  warmBarretenberg: vi.fn(async () => {}),
  originWasFresh: vi.fn(async () => true),
  getHardcodedArtifact: vi.fn(async (_name: string) => ({})),
}))
vi.mock("../src/platform/bbWasm", () => ({ warmBarretenberg: h.warmBarretenberg }))
vi.mock("../src/platform/storage/freshOrigin", () => ({ originWasFresh: h.originWasFresh }))
vi.mock("@obsidion/sdk", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@obsidion/sdk")>()),
  getHardcodedArtifact: h.getHardcodedArtifact,
}))

import { warmBoot } from "../src/bootWarmup"

afterEach(() => {
  h.warmBarretenberg.mockClear()
  h.originWasFresh.mockClear()
  h.getHardcodedArtifact.mockClear()
})

describe("warmBoot", () => {
  it.each(["/", "/claim", "/link", "/enter"])(
    "starts bb.js and the fresh-origin check on %s",
    (path) => {
      warmBoot(path)
      expect(h.warmBarretenberg).toHaveBeenCalledTimes(1)
      expect(h.originWasFresh).toHaveBeenCalledTimes(1)
    },
  )

  it("loads a payment link's escrow artifact once bb.js is in, and nowhere else", async () => {
    warmBoot("/")
    await Promise.resolve()
    expect(h.getHardcodedArtifact).not.toHaveBeenCalled()
    warmBoot("/link")
    await vi.waitFor(() => expect(h.getHardcodedArtifact).toHaveBeenCalledWith("paylinkDirect"))
  })

  it.each(["/pay/brisk-otter", "/request", "/auth/google/callback"])(
    "leaves bb.js for later on %s, whose PXE may never boot",
    (path) => {
      warmBoot(path)
      expect(h.warmBarretenberg).not.toHaveBeenCalled()
      expect(h.originWasFresh).toHaveBeenCalledTimes(1)
    },
  )
})
