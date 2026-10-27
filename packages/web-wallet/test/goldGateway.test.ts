import { beforeEach, describe, expect, it, vi } from "vitest"
import { pinnedOxideDeployment } from "@obsidion/core/oxide"

const DAI = "0x00000000000000000000000000000000000000d1"
const XAUT = "0x00000000000000000000000000000000000000d3"
const MAIN_PORTAL = "0x00000000000000000000000000000000000000aa"
const GOLD_PORTAL = "0x00000000000000000000000000000000000000cc"
const GOLD_PRICE = "0x00000000000000000000000000000000000000f9"
const l2 = (byte: string) => `0x${byte.repeat(32)}`

const bridge = (key: string, token: string, portal: string, byte: string) => ({
  key,
  bridgeId: `brg-${key}-sandbox`,
  token,
  portal,
  l2Token: l2(byte),
  plainWithdrawalExecutor: `0x${byte.repeat(20)}`,
})

const GOLD = {
  "fea-gold-sandbox": {
    project: "gold",
    bridges: { gold: "brg-xaut-sandbox" },
    contracts: { goldUsdPrice: GOLD_PRICE },
  },
}

const manifest = (features?: unknown) => ({
  schemaVersion: "5",
  deployments: [
    {
      label: "sandbox",
      deployedAt: "2026-10-20T00:00:00.000Z",
      updatedAt: "2026-10-20T00:00:00.000Z",
      chainId: "31337",
      rollupVersion: "1",
      enclaveUrl: "http://localhost:5071/rpc",
      ...(features ? { features } : {}),
      bridges: [bridge("xaut", XAUT, GOLD_PORTAL, "c3"), bridge("dai", DAI, MAIN_PORTAL, "a1")],
    },
  ],
})

const state = vi.hoisted(() => ({
  manifest: undefined as unknown,
  url: 0,
  pricedPortal: "",
  usdPerToken: 0n,
}))
vi.mock("../src/config/oxideTuple", () => ({
  ASSET_TUPLE_TIMEOUT_MS: 20_000,
  oxideProfileKey: (config: { oxideProfile: { manifestUrl: string } }) =>
    config.oxideProfile.manifestUrl,
  getOxideDeployment: async () => pinnedOxideDeployment(state.manifest, { portal: MAIN_PORTAL }),
  requireTupleField: (tuple: Record<string, string>, field: string) => tuple[field],
  l1PublicClient: () => ({
    readContract: async ({ address, functionName }: { address: string; functionName: string }) => {
      expect(address).toBe(GOLD_PRICE)
      if (functionName === "PORTAL") return state.pricedPortal
      if (functionName === "usdPerToken") return [state.usdPerToken, 1_800_000_000n]
      throw new Error(`unexpected read ${functionName}`)
    },
  }),
}))
vi.mock("../src/config/env", () => ({
  getConfig: () => ({ oxideProfile: { manifestUrl: `http://manifest.test/${state.url}.json` } }),
}))
import { getConfig } from "../src/config/env"
import { getGold, readGoldPrice } from "../src/features/gold/goldGateway"

beforeEach(() => {
  state.url += 1
  state.pricedPortal = GOLD_PORTAL
  state.usdPerToken = 4_010n * 10n ** 18n
})

describe("getGold", () => {
  it("is the bridge the gold feature binds, priced by its GoldUsdPrice", async () => {
    state.manifest = manifest(GOLD)
    const gold = await getGold(getConfig())
    expect(gold?.tuple.portal).toBe(GOLD_PORTAL)
    expect(gold?.price).toBe(GOLD_PRICE)
  })

  it("is undefined on a deployment without the feature, so Gold stays hidden", async () => {
    state.manifest = manifest()
    await expect(getGold(getConfig())).resolves.toBeUndefined()
  })

  it("refuses a price that prices another Portal, and tries again on the next read", async () => {
    state.manifest = manifest(GOLD)
    state.pricedPortal = MAIN_PORTAL
    await expect(getGold(getConfig())).rejects.toThrow(/not the gold bridge's portal/)
    state.pricedPortal = GOLD_PORTAL
    await expect(getGold(getConfig())).resolves.toMatchObject({ price: GOLD_PRICE })
  })
})

describe("readGoldPrice", () => {
  it("reads one ounce's USD price off the feature's contract", async () => {
    state.manifest = manifest(GOLD)
    await expect(readGoldPrice(getConfig())).resolves.toEqual({
      usdPerToken: 4_010n * 10n ** 18n,
      updatedAt: 1_800_000_000n,
    })
  })
})
