/**
 * The wallet chunk starts what the boot will wait on as soon as it runs: the fresh-origin check,
 * and bb.js's wasm, the PXE's largest download, except where no PXE boots on its own or another
 * tab runs the wallet.
 */
import type { getHardcodedArtifact } from "@obsidion/sdk"
import { afterEach, describe, expect, it, vi } from "vitest"
import { warmBoot } from "../../src/bootWarmup"
import { ACTIVE_TAB_LOCK } from "../../src/platform/storage/activeTabLifecycle"

const fakes = () => ({
  warmBarretenberg: vi.fn(async () => {}),
  originWasFresh: vi.fn(async () => true),
  getHardcodedArtifact: vi.fn<typeof getHardcodedArtifact>(async () => ({} as never)),
})

afterEach(() => vi.unstubAllGlobals())

describe("warmBoot", () => {
  it("loads a payment link's escrow artifact once bb.js is in, and nowhere else", async () => {
    const deps = fakes()
    await warmBoot("/", deps)
    await Promise.resolve()
    expect(deps.getHardcodedArtifact).not.toHaveBeenCalled()
    await warmBoot("/link", deps)
    await vi.waitFor(() => expect(deps.getHardcodedArtifact).toHaveBeenCalledWith("paylinkDirect"))
  })

  it.each(["/pay/brisk-otter", "/auth/google/callback"])(
    "leaves bb.js for later on %s, whose PXE may never boot",
    async (path) => {
      const deps = fakes()
      await warmBoot(path, deps)
      expect(deps.warmBarretenberg).not.toHaveBeenCalled()
      expect(deps.originWasFresh).toHaveBeenCalledTimes(1)
    },
  )

  const locks = (held: string[]) =>
    vi.stubGlobal("navigator", {
      ...navigator,
      locks: { query: async () => ({ held: held.map((name) => ({ name })), pending: [] }) },
    })

  it("leaves bb.js and a link's escrow artifact alone while another tab runs the wallet", async () => {
    const deps = fakes()
    locks([ACTIVE_TAB_LOCK])
    await warmBoot("/link", deps)
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(deps.warmBarretenberg).not.toHaveBeenCalled()
    expect(deps.getHardcodedArtifact).not.toHaveBeenCalled()
    expect(deps.originWasFresh).toHaveBeenCalledTimes(1)
  })

  it("starts them when no tab holds the wallet", async () => {
    const deps = fakes()
    locks(["another-lock"])
    await warmBoot("/link", deps)
    expect(deps.warmBarretenberg).toHaveBeenCalledTimes(1)
    await vi.waitFor(() => expect(deps.getHardcodedArtifact).toHaveBeenCalledWith("paylinkDirect"))
  })
})
