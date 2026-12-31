import type { OxideEnvTuple } from "@obsidion/core/types"
import { afterEach, describe, expect, it, vi } from "vitest"
import { RETIRED_READ_MS, retiredRollupsOf, type SourcePin } from "../src/app/retiredRollups"

const REGISTRY = "0xa9863b8f573d62377d987ccb9af6e0000f99d14a"
const V6 = { chainId: "1", registry: REGISTRY, rollupVersion: "2070860440" } as OxideEnvTuple

/** A deployment of mainnet's lineage, at `rollupVersion`, with an account factory and a name portal. */
const deployment = (rollupVersion: string, over: Partial<OxideEnvTuple> = {}) =>
  ({
    ...V6,
    rollupVersion,
    accountFactory: "0x187d19eccbf2909ad3d71b798a8704d950b9c3ee",
    namePortal: "0x158161b257f9bad34c12dd8d52638424b216c3a2",
    ...over,
  } as OxideEnvTuple)

const V5 = deployment("4248422647")
const source = (...portals: string[]) => ({
  manifestUrl: "https://manifests.test/v5.json",
  pins: portals.map((portal) => ({ portal })),
})
/** Each pin's deployment by its portal; a portal with none fails to load. */
const loading =
  (byPortal: Record<string, OxideEnvTuple | Promise<never>>) =>
  ({ portal }: SourcePin): Promise<OxideEnvTuple> => {
    const found = byPortal[portal]
    if (!found) return Promise.reject(new Error(`no manifest for ${portal}`))
    return Promise.resolve(found)
  }

describe("retiredRollupsOf", () => {
  afterEach(() => vi.useRealTimers())

  it("adds an earlier generation's rollup that shares this one's chain and name registry", async () => {
    const listed = deployment("17")
    const retired = await retiredRollupsOf(V6, [source("0xv5")], {
      listed: async () => [listed],
      load: loading({ "0xv5": V5 }),
    })
    expect(retired).toEqual([listed, V5])
  })

  it.each([
    { name: "another name registry", tuple: deployment("4248422647", { registry: "0x563b" }) },
    { name: "another chain", tuple: deployment("4248422647", { chainId: "11155111" }) },
    { name: "this rollup", tuple: deployment(V6.rollupVersion) },
    { name: "no account factory", tuple: deployment("4248422647", { accountFactory: undefined }) },
  ])("leaves out an earlier generation's deployment on $name", async ({ tuple }) => {
    const retired = await retiredRollupsOf(V6, [source("0xother")], {
      listed: async () => [],
      load: loading({ "0xother": tuple }),
    })
    expect(retired).toEqual([])
  })

  it("keeps what loaded when another manifest or the pinned list fails", async () => {
    const retired = await retiredRollupsOf(V6, [source("0xgone", "0xv5")], {
      listed: () => Promise.reject(new Error("the pinned manifest did not load")),
      load: loading({ "0xv5": V5 }),
    })
    expect(retired).toEqual([V5])
  })

  it("gives up on a manifest that never answers", async () => {
    vi.useFakeTimers()
    const read = retiredRollupsOf(V6, [source("0xslow", "0xv5")], {
      listed: async () => [],
      load: loading({ "0xslow": new Promise<never>(() => {}), "0xv5": V5 }),
    })
    await vi.advanceTimersByTimeAsync(RETIRED_READ_MS)
    await expect(read).resolves.toEqual([V5])
  })
})
