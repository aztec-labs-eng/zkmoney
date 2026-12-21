import assert from "node:assert/strict"
import { test } from "node:test"
import {
  deploymentSpotHoldings,
  pinnedOxideDeployment,
  profileHoldingsProblems,
  unwordedAssets,
} from "../../dist/oxide/index.js"

const DAI = "0x6B175474E89094C44Da98b954EedeAC495271d0F"
const SUSDS = "0xa3931d71877C0E7a3148CB7Eb4463524FEc27fbD"
const SHARE = "0xbeef088055857739C12CD3765F20b7679Def0f51"
const WETH = "0xC02aaA39b223FE8D0A0e5C4F27eAD9083C756Cc2"
const WBTC = "0x2260FAC5E5542a773Aa44fBCfeDf7C193bc2C599"
const DAI_PORTAL = "0x1E6142c98D83c8D14b09668d90583E940A646458"
const SUSDS_PORTAL = "0x2E6142c98D83c8D14b09668d90583E940A646458"
const SHARE_PORTAL = "0x3E6142c98D83c8D14b09668d90583E940A646458"
const WETH_PORTAL = "0x5E6142c98D83c8D14b09668d90583E940A646458"
const WBTC_PORTAL = "0x6E6142c98D83c8D14b09668d90583E940A646458"
const GONE = "0x4E6142c98D83c8D14b09668d90583E940A646458"
const l2 = (byte) => `0x${byte.repeat(32)}`

const bridge = (key, token, portal, byte) => ({
  key,
  bridgeId: `brg-${key}-v6`,
  token,
  underlying: token,
  portal,
  l2Token: l2(byte),
})

const SKY_FEATURE = {
  project: "sky",
  bridges: { dai: "brg-dai-v6", sUsds: "brg-susds-v6" },
  contracts: {
    skyEscrowFactory: "0x00000000000000000000000000000000000000fa",
    skyWithdrawalExecutor: "0x00000000000000000000000000000000000000e5",
  },
}

const deployment = (features = { "fea-sky-v6": SKY_FEATURE }) =>
  pinnedOxideDeployment(
    {
      schemaVersion: "5",
      deployments: [
        {
          label: "v6.0.0",
          gitSha: "c92f24e54e11222d5255e653d673851122cbbf04",
          deployedAt: "2026-10-13T20:24:20.754Z",
          updatedAt: "2026-10-14T20:24:20.754Z",
          chainId: "1",
          rollupVersion: "2934756905",
          enclaveUrl: "https://enclave.example/rpc",
          feeToken: DAI,
          bridges: [
            bridge("dai", DAI, DAI_PORTAL, "a1"),
            bridge("susds", SUSDS, SUSDS_PORTAL, "b2"),
            bridge("steakusdc", SHARE, SHARE_PORTAL, "c3"),
            bridge("weth", WETH, WETH_PORTAL, "d4"),
            bridge("wbtc", WBTC, WBTC_PORTAL, "e5"),
          ],
          features,
        },
      ],
    },
    { portal: DAI_PORTAL },
  ).deployment

const ETH_PRICE = { kind: "defillama", coin: `ethereum:${WETH}` }
const BTC_PRICE = { kind: "defillama", coin: `ethereum:${WBTC}` }
const ETH = { id: "eth", portal: WETH_PORTAL, price: ETH_PRICE }
const BTC = { id: "btc", portal: WBTC_PORTAL, price: BTC_PRICE }
const STEAK = { id: "steakusdc", portal: SHARE_PORTAL, base: DAI_PORTAL, conversion: "Psm" }

test("an invest portal is a spot holding on its bridge, in profile order", () => {
  const d = deployment()
  const [, , , weth, wbtc] = d.bridges

  assert.deepEqual(deploymentSpotHoldings(d, [BTC, ETH]), {
    holdings: [
      { id: "btc", kind: "spot", l2Token: l2("e5"), held: wbtc, price: BTC_PRICE },
      { id: "eth", kind: "spot", l2Token: l2("d4"), held: weth, price: ETH_PRICE },
    ],
    rejected: [],
  })
})

test("an invest portal keeps a market source the wallet reads, and drops any other alone", () => {
  const market = { kind: "coinmarketcap", id: 1027 }
  const read = (entry) => deploymentSpotHoldings(deployment(), [entry]).holdings[0]?.market

  assert.deepEqual(read({ ...ETH, market }), market)
  for (const other of [
    { kind: "coingecko", id: 1027 },
    { kind: "coinmarketcap", id: "1027" },
  ]) {
    const { holdings, rejected } = deploymentSpotHoldings(deployment(), [{ ...ETH, market: other }])
    assert.equal(holdings[0].market, undefined)
    assert.deepEqual(rejected, [])
  }
})

test("a profile with no invest portals, or one whose portal the deployment lacks, has no spot holding", () => {
  const none = { holdings: [], rejected: [] }

  assert.deepEqual(deploymentSpotHoldings(deployment()), none)
  assert.deepEqual(deploymentSpotHoldings(deployment(), [{ ...ETH, portal: GONE }]), none)
  assert.deepEqual(deploymentSpotHoldings({ ...deployment(), features: undefined }), none)
})

const USDC = "0xA0b86991c6218b36c1d19d4a2e9Eb0cE3606eB48"
const EXECUTOR = "0x00000000000000000000000000000000000000e1"
const TRADE_ADAPTERS = {
  makerPsm: "0x00000000000000000000000000000000000000a1",
  uniswapV3: "0x00000000000000000000000000000000000000a2",
  portalDeposit: "0x00000000000000000000000000000000000000a3",
}
const executorFeature = (adapters = TRADE_ADAPTERS) => ({
  project: "multistep",
  bridges: {},
  contracts: {
    multiStepExecutor: EXECUTOR,
    ...Object.fromEntries(Object.entries(adapters).map(([kind, at]) => [`${kind}Adapter`, at])),
  },
})
const tradable = (adapters) =>
  deployment({ "fea-sky-v6": SKY_FEATURE, "fea-multistep-v6": executorFeature(adapters) })
const PATH = [{ fee: 500, token: USDC }]
const TRADED = { ...ETH, base: DAI_PORTAL, conversion: "UniswapV3", path: PATH }

test("an entry with a base and a conversion is traded through the deployment's executor", () => {
  const d = tradable()
  const [dai] = d.bridges
  const executor = { id: "fea-multistep-v6", address: EXECUTOR, adapters: TRADE_ADAPTERS }
  const trade = (entry) => deploymentSpotHoldings(d, [entry]).holdings[0]?.trade

  assert.deepEqual(trade(TRADED), {
    base: dai,
    executor,
    conversion: "UniswapV3",
    path: PATH,
    maxSlippageBps: 100,
  })
  assert.equal(trade({ ...TRADED, maxSlippageBps: 50 }).maxSlippageBps, 50)
  assert.equal(trade(ETH), undefined)
})

test("an entry whose trade the deployment cannot run is rejected with its reason", () => {
  const { uniswapV3, ...noSwap } = TRADE_ADAPTERS
  const cases = [
    [
      "a conversion it does not run",
      tradable(),
      { ...TRADED, conversion: "Curve" },
      "conversion Curve",
    ],
    ["a base with no conversion", tradable(), { ...ETH, base: DAI_PORTAL }, "conversion undefined"],
    ["a base that is no bridge", tradable(), { ...TRADED, base: GONE }, `base ${GONE}`],
    ["its own portal as base", tradable(), { ...TRADED, base: WETH_PORTAL }, `base ${WETH_PORTAL}`],
    ["no path", tradable(), { ...TRADED, path: undefined }, "path"],
    [
      "a hop that is no token",
      tradable(),
      { ...TRADED, path: [{ fee: 500, token: "usdc" }] },
      "path",
    ],
    ["a path that is no list", tradable(), { ...TRADED, path: "usdc" }, "path"],
    ["an empty path", tradable(), { ...TRADED, path: [] }, "path"],
    ["a null hop", tradable(), { ...TRADED, path: [null] }, "path"],
    [
      "a fee no uint24 holds",
      tradable(),
      { ...TRADED, path: [{ fee: 0x1000000, token: PATH[0].token }] },
      "path",
    ],
    [
      "more than four hops",
      tradable(),
      { ...TRADED, path: Array.from({ length: 5 }, () => PATH[0]) },
      "path",
    ],
    ["a slippage out of range", tradable(), { ...TRADED, maxSlippageBps: 0 }, "maxSlippageBps 0"],
    ["no executor", deployment(), TRADED, "UniswapV3"],
    ["an executor without the swap", tradable(noSwap), TRADED, "fea-multistep-v6 uniswapV3Adapter"],
  ]
  for (const [name, d, entry, detail] of cases) {
    const { holdings, rejected } = deploymentSpotHoldings(d, [entry, BTC])
    assert.deepEqual(
      holdings.map((h) => h.id),
      ["btc"],
      name,
    )
    assert.deepEqual(
      rejected.map((r) => [r.id, r.detail]),
      [["eth", detail]],
      name,
    )
  }
})

test("a trade of an asset other than wrapped ether is rejected: its sale has no tip price", () => {
  const traded = { ...BTC, base: DAI_PORTAL, conversion: "UniswapV3", path: PATH }
  const { holdings, rejected } = deploymentSpotHoldings(tradable(), [ETH, traded])

  assert.deepEqual(
    holdings.map((h) => h.id),
    ["eth"],
  )
  assert.deepEqual(rejected, [{ id: "btc", code: "holding.unsupported", detail: "asset wbtc" }])
})

test("an invest portal the wallet cannot read is rejected with its reason, and hides no other", () => {
  const cases = [
    ["a price kind it does not read", { ...ETH, price: { kind: "chainlink" } }, "price chainlink"],
    ["a price with no coin", { ...ETH, price: { kind: "defillama" } }, "price coin undefined"],
    [
      "a coin that is no token",
      { ...ETH, price: { ...ETH_PRICE, coin: "weth" } },
      "price coin weth",
    ],
    [
      "a coin on another chain",
      { ...ETH, price: { ...ETH_PRICE, coin: `base:${WETH}` } },
      `price coin base:${WETH}`,
    ],
    ["a manifest feature's id", { ...ETH, id: "fea-sky-v6" }, "fea-sky-v6"],
    ["a savings portal's id", { ...ETH, id: STEAK.id }, STEAK.id],
    ["an earlier entry's id", { ...ETH, id: BTC.id }, BTC.id],
    ["a Savings feature's token", { ...ETH, portal: SUSDS_PORTAL }, `portal ${SUSDS_PORTAL}`],
    ["a savings portal's token", { ...ETH, portal: SHARE_PORTAL }, `portal ${SHARE_PORTAL}`],
    ["an earlier entry's token", { ...ETH, portal: WBTC_PORTAL }, `portal ${WBTC_PORTAL}`],
  ]
  for (const [name, entry, detail] of cases) {
    const read = deploymentSpotHoldings(deployment(), [BTC, entry], [STEAK])

    assert.deepEqual(
      read.holdings.map(({ id }) => id),
      ["btc"],
      name,
    )
    assert.deepEqual(read.rejected, [{ id: entry.id, code: "holding.unsupported", detail }], name)
  }
})

test("a profile whose invest portals and assets the pinned deployment holds has no problems", () => {
  const portals = { main: [DAI_PORTAL], savings: [], invest: [ETH, BTC] }

  assert.deepEqual(profileHoldingsProblems(deployment(), { portals, invest: ["eth"] }), [])
})

test("an investing asset listed under holdings is a problem: Savings would list it", () => {
  const portals = { main: [DAI_PORTAL], savings: [], invest: [ETH] }

  assert.deepEqual(
    profileHoldingsProblems(deployment(), { portals, holdings: ["eth"], invest: ["eth"] }),
    ["holding eth is no holding of v6.0.0"],
  )
})

test("an invest portal the deployment lacks, an asset it rejects, or one no portal names, is a problem", () => {
  const lost = { ...BTC, portal: GONE }
  const unpriced = { ...ETH, price: { kind: "chainlink" } }
  const portals = { main: [DAI_PORTAL], savings: [], invest: [lost, unpriced] }

  assert.deepEqual(
    profileHoldingsProblems(deployment(), { portals, invest: ["btc", "eth", "gold"] }),
    [
      `invest portal btc ${GONE} is no bridge of v6.0.0`,
      "investing asset eth is refused: holding.unsupported price chainlink",
      "invest lists gold, which is no investing asset of v6.0.0",
    ],
  )
})

test("an asset the profile lists with no words in investCopy is unworded", () => {
  assert.deepEqual(unwordedAssets({ invest: ["eth", "btc"], investCopy: { eth: {} } }), ["btc"])
  assert.deepEqual(unwordedAssets({ invest: ["eth"] }), ["eth"])
  assert.deepEqual(unwordedAssets({ investCopy: { eth: {} } }), [])
})
