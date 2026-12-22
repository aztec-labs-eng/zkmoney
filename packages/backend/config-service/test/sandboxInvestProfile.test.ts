import { describe, expect, it } from "vitest"
import type { SandboxInvestAsset } from "../src/generateSandboxProfile.ts"
import {
  L2,
  PORTAL,
  SKY_PORTAL,
  SUSDS,
  build,
  liveVersion,
  skyManifest,
} from "./sandboxProfileFixtures.ts"

const WETH_PORTAL = "0xaAaAaAaaAaAaAaaAaAAAAAAAAaaaAaAaAaaAaaAa"
const WETH = "0xBbBbBbBbBbBbBbBbBbBbBbBbBbBbBbBbBbBbBbBb"
const SKY = "fea-sky-v4"
const SKY_SAVINGS = { id: SKY, portal: SKY_PORTAL, base: PORTAL, conversion: "DaiUsds" }

/** Sky's bridge, the WETH bridge unless `weth` is false, then DAI's. */
const manifest = ({ weth = true } = {}) =>
  skyManifest(
    weth ? [{ bridgeId: "brg-weth-v4", portal: WETH_PORTAL, token: WETH, l2Token: L2("d") }] : [],
  )
const readSymbol = async (token: string) => (token === SUSDS ? "sUSDS" : "WETH")
const PRICE = { kind: "defillama", coin: `ethereum:${WETH}` } as const
const WORDS = { name: "Coin", symbol: "CN", about: "a", priceFrom: "b", risk: "c" }
const invest: Record<string, SandboxInvestAsset> = {
  eth: { bridge: "weth", price: PRICE, words: WORDS },
}

describe("the sandbox's investing assets", () => {
  it("lists an asset on its bridge with its price and words, and keeps its portal out of Main and Savings", async () => {
    const version = liveVersion(await build({ manifest: manifest(), readSymbol, invest }))
    expect(version.portals).toEqual({
      main: [PORTAL],
      savings: [SKY_SAVINGS],
      invest: [
        {
          id: "eth",
          portal: WETH_PORTAL,
          price: PRICE,
        },
      ],
    })
    expect(version.invest).toEqual(["eth"])
    expect(version.investCopy).toEqual({ eth: WORDS })
    expect(version.holdings).toEqual([SKY])
  })

  it("names the savings portal and no asset for a deployment without the asset's bridge", async () => {
    const version = liveVersion(
      await build({ manifest: manifest({ weth: false }), readSymbol, invest }),
    )
    expect(version.portals).toEqual({ main: [PORTAL], savings: [SKY_SAVINGS] })
    expect(version).not.toHaveProperty("invest")
    expect(version).not.toHaveProperty("investCopy")
    expect(version.holdings).toEqual([SKY])
  })

  it("refuses an asset whose price the wallet cannot read", async () => {
    const unpriced = { eth: { ...invest.eth!, price: { kind: "defillama", coin: "ether" } } }
    await expect(build({ manifest: manifest(), readSymbol, invest: unpriced })).rejects.toThrow(
      /investing asset eth is refused/,
    )
  })
})
