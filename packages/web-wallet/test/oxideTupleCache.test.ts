import type { OxideEnvTuple } from "@obsidion/core/types"
import { Network } from "@obsidion/core/constants"
import { describe, expect, it, vi } from "vitest"
import type { WebWalletConfig } from "../src/config/env"

const load = vi.hoisted(() => vi.fn())
vi.mock("@obsidion/front-core", async (original) => ({
  ...(await original<typeof import("@obsidion/front-core")>()),
  loadOxideManifestTuple: load,
}))
const { getCachedOxideTuple, getOxideTuple, primeOxideTuple } = await import("../src/config/oxideTuple")
const config = (portal: string) =>
  ({
    network: Network.SANDBOX,
    oxideProfile: { manifestUrl: "http://localhost/oxide.json", portal },
  } as WebWalletConfig)
const tuple = { registrationController: `0x${"11".repeat(20)}` } as OxideEnvTuple

describe("resolved deployment cache", () => {
  it("makes a completed read available synchronously only for its profile", async () => {
    const current = config("read")
    load.mockResolvedValueOnce(tuple)
    expect(getCachedOxideTuple(current)).toBeUndefined()
    await expect(getOxideTuple(current)).resolves.toBe(tuple)
    expect(getCachedOxideTuple(current)).toBe(tuple)
    expect(getCachedOxideTuple(config("other"))).toBeUndefined()
  })

  it("makes a primed deployment available without waiting for a promise", () => {
    const current = config("primed")
    primeOxideTuple(current, tuple)
    expect(getCachedOxideTuple(current)).toBe(tuple)
  })

  it("does not let an older read replace the active deployment", async () => {
    let resolve!: (tuple: OxideEnvTuple) => void
    load.mockReturnValueOnce(
      new Promise((done) => {
        resolve = done
      }),
    )
    const previous = getOxideTuple(config("previous"))
    const current = config("current")
    const next = { ...tuple, portal: "current" }
    primeOxideTuple(current, next)
    resolve(tuple)
    await previous
    expect(getCachedOxideTuple(current)).toBe(next)
    expect(getCachedOxideTuple(config("previous"))).toBeUndefined()
  })
})
