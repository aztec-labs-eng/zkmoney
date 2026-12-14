import { readFileSync } from "fs"
import { describe, expect, it } from "vitest"
import { SANDBOX_INVEST_PATH, type SandboxInvestAsset } from "../src/generateSandboxProfile.ts"
import { L2, PORTAL, build, liveVersion, manifestDoc } from "./sandboxProfileFixtures.ts"

const SKY_PORTAL = "0x7777777777777777777777777777777777777777"
const WETH_PORTAL = "0xaAaAaAaaAaAaAaaAaAAAAAAAAaaaAaAaAaaAaaAa"
const SUSDS = "0x8888888888888888888888888888888888888888"
const WETH = "0xBbBbBbBbBbBbBbBbBbBbBbBbBbBbBbBbBbBbBbBb"
const SKY = "fea-sky-v4"

/** One schema 5 deployment: Sky's sUSDS bridge, the WETH bridge unless `weth` is false, then the envelope's DAI bridge. */
const manifest = ({ weth = true } = {}) => {
  const { portal, token, l2Token, ...shared } = manifestDoc().deployments[0]
  return {
    schemaVersion: "5",
    deployments: [
      {
        ...shared,
        features: {
          [SKY]: {
            project: "sky",
            bridges: { sUsds: "brg-susds-v4", dai: "brg-dai-v4" },
            contracts: {
              skyEscrowFactory: "0x9999999999999999999999999999999999999999",
              skyWithdrawalExecutor: "0x5555555555555555555555555555555555555555",
            },
          },
        },
        bridges: [
          { bridgeId: "brg-susds-v4", portal: SKY_PORTAL, token: SUSDS, l2Token: L2("b") },
          ...(weth
            ? [{ bridgeId: "brg-weth-v4", portal: WETH_PORTAL, token: WETH, l2Token: L2("d") }]
            : []),
          { bridgeId: "brg-dai-v4", portal, token, l2Token },
        ],
      },
    ],
  }
}
const readSymbol = async (token: string) => (token === SUSDS ? "sUSDS" : "WETH")
const invest = JSON.parse(readFileSync(SANDBOX_INVEST_PATH, "utf8")) as Record<
  string,
  SandboxInvestAsset
>

describe("the sandbox's investing assets", () => {
  it("lists ETH on the WETH bridge, priced as mainnet's WETH, and keeps its portal out of Main and Savings", async () => {
    const version = liveVersion(await build({ manifest: manifest(), readSymbol, invest }))
    expect(version.portals).toEqual({
      main: [PORTAL],
      savings: [{ id: SKY, portal: SKY_PORTAL, base: PORTAL, conversion: "DaiUsds" }],
      invest: [
        {
          id: "eth",
          portal: WETH_PORTAL,
          price: {
            kind: "defillama",
            coin: "ethereum:0xC02aaA39b223FE8D0A0e5C4F27eAD9083C756Cc2",
          },
        },
      ],
    })
    expect(version.invest).toEqual(["eth"])
    expect(version.investCopy).toEqual({
      eth: expect.objectContaining({ name: "Ether", symbol: "ETH" }),
    })
    expect(version.holdings).toEqual([SKY])
  })

  it("carries no portals and no asset for a deployment without the asset's bridge", async () => {
    const version = liveVersion(
      await build({ manifest: manifest({ weth: false }), readSymbol, invest }),
    )
    expect(version).not.toHaveProperty("portals")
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
