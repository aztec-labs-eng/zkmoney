import { describe, expect, it, vi } from "vitest"
import { buildSandboxProfile } from "../src/generateSandboxProfile.ts"
import { L2, PORTAL, build, liveVersion, manifestDoc } from "./sandboxProfileFixtures.ts"

const SKY_PORTAL = "0x7777777777777777777777777777777777777777"
const ASSET_PORTAL = "0x8888888888888888888888888888888888888888"
const ASSET_TOKEN = "0x9999999999999999999999999999999999999999"
const FEED = "0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"
const ELSEWHERE = "0x1212121212121212121212121212121212121212"
const SKY_CONVERTER_ADAPTER = "0x1313131313131313131313131313131313131313"
const MAKER_PSM_ADAPTER = "0x1414141414141414141414141414141414141414"
const UNISWAP_V3_ADAPTER = "0x1515151515151515151515151515151515151515"
const ID = "invest-sasset-v4"
const WORDS = {
  name: "Sandbox Asset",
  symbol: "SAST",
  about: "A test asset",
  priceFrom: "A sandbox feed",
  risk: "Test funds only",
}
const SAVINGS = [{ id: "fea-sky-v4", portal: SKY_PORTAL, base: PORTAL, conversion: "DaiUsds" }]

/** Sky's savings, listed, and, unless `asset` is false, an investing asset's bridge. */
const withAsset = ({
  adapters = {},
  asset = true,
}: { adapters?: object; asset?: boolean } = {}) => {
  const { portal, token, l2Token, ...shared } = manifestDoc().deployments[0]
  return {
    schemaVersion: "5",
    deployments: [
      {
        ...shared,
        features: {
          "fea-sky-v4": {
            project: "sky",
            bridges: { sUsds: "brg-susds-v4", dai: "brg-dai-v4" },
            contracts: {
              skyEscrowFactory: "0xbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb",
              skyWithdrawalExecutor: "0xcccccccccccccccccccccccccccccccccccccccc",
            },
          },
          "fea-multistep-v4": {
            project: "multistep",
            bridges: {},
            contracts: {
              multiStepExecutor: "0xdddddddddddddddddddddddddddddddddddddddd",
              portalDepositAdapter: "0xeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee",
              ...adapters,
            },
          },
        },
        bridges: [
          {
            portal: SKY_PORTAL,
            token: L2("b").slice(0, 42),
            l2Token: L2("b"),
            bridgeId: "brg-susds-v4",
          },
          ...(asset
            ? [
                {
                  portal: ASSET_PORTAL,
                  token: ASSET_TOKEN,
                  l2Token: L2("c"),
                  bridgeId: "brg-sasset-v4",
                },
              ]
            : []),
          { portal, token, l2Token, bridgeId: "brg-dai-v4" },
        ],
      },
    ],
  }
}
const asset = {
  id: ID,
  portal: ASSET_PORTAL,
  base: PORTAL,
  conversion: "None",
  price: { kind: "chainlink", feed: FEED },
}
const readSymbol = async (token: string) => (token === ASSET_TOKEN ? "SAST" : "sUSDS")
const investBuild = (overrides: Partial<Parameters<typeof buildSandboxProfile>[0]> = {}) =>
  build({
    manifest: withAsset(),
    readSymbol,
    invest: [asset],
    investCopy: { "invest-sasset": WORDS },
    ...overrides,
  })

describe("investing assets", () => {
  it("lists each asset under portals.invest, beside Main and the savings it already lists", async () => {
    const version = liveVersion(await investBuild())
    expect(version.portals).toEqual({ main: [PORTAL], savings: SAVINGS, invest: [asset] })
    expect(version.invest).toEqual([ID])
    expect(version.investCopy).toEqual({ [ID]: WORDS })
  })

  it("leaves the holdings and assets as a deployment without the asset has them", async () => {
    const without = liveVersion(await investBuild({ manifest: withAsset({ asset: false }) }))
    const listed = liveVersion(await investBuild())
    expect(listed.invest).toEqual([ID])
    expect(listed.holdings).toEqual(without.holdings)
    expect(listed.assets).toEqual(without.assets)
    expect(listed.portals?.main).toEqual(without.portals?.main)
    expect(listed.portals?.savings).toEqual(without.portals?.savings)
  })

  it("names no asset for the bridge of an investing asset the wallet refuses", async () => {
    const unlisted = { ...asset, price: { kind: "pyth", feed: FEED } }
    const version = liveVersion(await investBuild({ invest: [unlisted] }))
    expect(version.assets?.map(({ portal }) => portal)).toEqual([PORTAL, SKY_PORTAL])
  })

  it("lists no asset off the pinned deployment, and keeps Main and the savings it lists", async () => {
    const warn = vi.fn()
    for (const invest of [[], [{ ...asset, portal: ELSEWHERE }]]) {
      const version = liveVersion(await investBuild({ invest, warn }))
      expect(version.portals).toEqual({ main: [PORTAL], savings: SAVINGS })
      expect(version).not.toHaveProperty("invest")
      expect(version).not.toHaveProperty("investCopy")
    }
    expect(warn).not.toHaveBeenCalledWith(expect.stringMatching(/invest-sasset/))
  })

  it.each([
    [
      "a price kind the wallet cannot read",
      { price: { kind: "pyth", feed: FEED } },
      {},
      "holding.unsupported",
    ],
    [
      "a conversion whose adapter the executor lacks",
      { conversion: "DaiUsds" },
      {},
      "holding.unusableAddress",
    ],
    [
      "a conversion whose adapter the executor has",
      { conversion: "DaiUsds" },
      { skyConverterAdapter: SKY_CONVERTER_ADAPTER },
      undefined,
    ],
    [
      "a Uniswap path whose adapters the executor has",
      { conversion: "UniswapV3", path: [{ fee: 500, token: ASSET_TOKEN }] },
      { makerPsmAdapter: MAKER_PSM_ADAPTER, uniswapV3Adapter: UNISWAP_V3_ADAPTER },
      undefined,
    ],
    [
      "a Uniswap path without the swap adapter",
      { conversion: "UniswapV3", path: [{ fee: 500, token: ASSET_TOKEN }] },
      { makerPsmAdapter: MAKER_PSM_ADAPTER },
      "holding.unusableAddress: fea-multistep-v4 uniswapV3Adapter",
    ],
  ])("lists an asset only when the wallet can use it: %s", async (_, change, adapters, refusal) => {
    const entry = { ...asset, ...change }
    const warn = vi.fn()
    const manifest = withAsset({ adapters })
    const version = liveVersion(await investBuild({ manifest, invest: [entry], warn }))
    if (refusal) {
      expect(version).not.toHaveProperty("invest")
      expect(version.portals?.invest).toBeUndefined()
      expect(warn).toHaveBeenCalledWith(expect.stringContaining(`${ID} (${refusal}`))
    } else {
      expect(version.invest).toEqual([ID])
      expect(version.portals?.invest).toEqual([entry])
      expect(warn).not.toHaveBeenCalledWith(expect.stringMatching(/invest-sasset/))
    }
  })

  it("refuses a listed asset without words", async () => {
    await expect(investBuild({ investCopy: {} })).rejects.toThrow(/invest-sasset.*no words/)
  })
})
