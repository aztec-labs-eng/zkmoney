import { beforeEach, describe, expect, it, vi } from "vitest"

const MANIFEST = "http://manifest.test/staging.json"
const DAI_PORTAL = "0x00000000000000000000000000000000000000aa"
const SKY_PORTAL = "0x00000000000000000000000000000000000000bb"
const state = vi.hoisted(() => ({
  listed: undefined as Promise<unknown> | undefined,
  factory: "0x00000000000000000000000000000000000000ff" as string | undefined,
  discover: vi.fn(),
  load: vi.fn(),
}))
vi.mock("@obsidion/front-core", async (original) => ({
  ...(await original<typeof import("@obsidion/front-core")>()),
  discoverSavingsPortal: (...args: unknown[]) => state.discover(...args),
  loadOxideManifestTuple: (...args: unknown[]) => state.load(...args),
}))
vi.mock("../src/config/oxideTuple", () => ({
  getAssetTuple: () => state.listed,
  getOxideTuple: async () => ({ portal: DAI_PORTAL, skyEscrowFactory: state.factory }),
  l1PublicClient: () => ({ readContract: vi.fn() }),
}))
vi.mock("../src/config/env", () => ({
  getConfig: () => ({ assets: [], oxideProfile: { manifestUrl: MANIFEST, portal: DAI_PORTAL } }),
}))
import { getConfig } from "../src/config/env"
import { getSavingsTuple, moveSummary } from "../src/features/savings/savingsGateway"

const config = () =>
  ({
    ...getConfig(),
    oxideProfile: { manifestUrl: MANIFEST, portal: `${DAI_PORTAL}${Math.random()}` },
    network: "testnet",
  } as never)

beforeEach(() => {
  state.discover.mockReset()
  state.load.mockReset()
  state.listed = undefined
  state.factory = "0x00000000000000000000000000000000000000ff"
})

describe("getSavingsTuple", () => {
  it("takes the profile's sUSDS asset first", async () => {
    state.listed = Promise.resolve({ portal: SKY_PORTAL, version: "v12-sky" })
    await expect(getSavingsTuple(config())).resolves.toEqual({
      portal: SKY_PORTAL,
      version: "v12-sky",
    })
    expect(state.discover).not.toHaveBeenCalled()
  })

  it("falls back to the portal the DAI entry's factory names, looked up in the same manifest", async () => {
    state.discover.mockResolvedValue(SKY_PORTAL)
    state.load.mockResolvedValue({ portal: SKY_PORTAL, version: "v12-sky" })
    await expect(getSavingsTuple(config())).resolves.toEqual({
      portal: SKY_PORTAL,
      version: "v12-sky",
    })
    expect(state.load).toHaveBeenCalledWith({
      manifestUrl: MANIFEST,
      portal: SKY_PORTAL,
      network: "testnet",
    })
  })

  it("finds nothing where the DAI entry names no factory", async () => {
    state.factory = undefined
    state.discover.mockResolvedValue(undefined)
    await expect(getSavingsTuple(config())).resolves.toBeUndefined()
    expect(state.load).not.toHaveBeenCalled()
  })
})

describe("moveSummary", () => {
  const ONE = 10n ** 18n
  it("gives up on a lookup that never answers, so the next read tries again", async () => {
    vi.useFakeTimers()
    try {
      state.discover.mockReturnValueOnce(new Promise(() => {}))
      const same = config()
      const stalled = getSavingsTuple(same)
      const settled = expect(stalled).rejects.toThrow("timed out")
      await vi.advanceTimersByTimeAsync(20_000)
      await settled
      state.discover.mockResolvedValue(SKY_PORTAL)
      state.load.mockResolvedValue({ portal: SKY_PORTAL, version: "v12-sky" })
      await expect(getSavingsTuple(same)).resolves.toMatchObject({ portal: SKY_PORTAL })
    } finally {
      vi.useRealTimers()
    }
  })

  it("names a move by its dollar value and route, pricing a move out's shares at the vault", () => {
    expect(moveSummary("in", 25n * ONE)).toBe("$25.00 to Savings")
    expect(moveSummary("in", 25n * ONE + 5n * 10n ** 17n)).toBe("$25.50 to Savings")
    // A move out of 255.178858708317111766 shares at a 1.07 share price is $273.04, not the share count.
    const price = (107n * ONE) / 100n
    expect(moveSummary("out", 255_178858708317111766n, price)).toBe("$273.04 to Main Account")
    // MAX out burns every share: the summary is the position's value.
    const shares = 700n * ONE
    expect(moveSummary("out", shares, 714287899390558444472n / 700n)).toBe(
      "$714.28 to Main Account",
    )
    expect(moveSummary("out", shares)).toBe("Savings to Main Account")
  })
})
