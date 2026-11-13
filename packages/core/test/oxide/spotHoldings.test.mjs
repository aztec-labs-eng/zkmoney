import assert from "node:assert/strict"
import { test } from "node:test"
import {
  deploymentHoldings,
  holdingCatalog,
  investCatalog,
  pinnedHoldings,
  pinnedOxideDeployment,
  profileHoldingsProblems,
} from "../../dist/oxide/index.js"

const DAI = "0x6B175474E89094C44Da98b954EedeAC495271d0F"
const WETH = "0xC02aaA39b223FE8D0A0e5C4F27eAD9083C756Cc2"
const WBTC = "0x2260FAC5E5542a773Aa44fBCfeDf7C193bc2C599"
const SHARE = "0xbeef088055857739C12CD3765F20b7679Def0f51"
const DAI_PORTAL = "0x1E6142c98D83c8D14b09668d90583E940A646458"
const WETH_PORTAL = "0x2E6142c98D83c8D14b09668d90583E940A646458"
const WBTC_PORTAL = "0x3E6142c98D83c8D14b09668d90583E940A646458"
const SHARE_PORTAL = "0x4E6142c98D83c8D14b09668d90583E940A646458"
const GONE_PORTAL = "0x5E6142c98D83c8D14b09668d90583E940A646458"
const ETH_USD = "0x5f4eC3Df9cbd43714FE2740f5E3616155c5b8419"
const BTC_USD = "0xF4030086522a5bEEa4988F8cA5B36dbC97BeE88c"
const EXECUTOR = "0x00000000000000000000000000000000000000e7"
const ZERO = `0x${"0".repeat(40)}`
const ADAPTERS = {
  erc4626: "0x0000000000000000000000000000000000000ad1",
  portalDeposit: "0x0000000000000000000000000000000000000ad2",
  skyConverter: "0x0000000000000000000000000000000000000ad3",
  makerPsm: "0x0000000000000000000000000000000000000ad4",
  uniswapV3: "0x0000000000000000000000000000000000000ad5",
}
const l2 = (byte) => `0x${byte.repeat(32)}`

const bridge = (key, token, portal, byte) => ({
  key,
  bridgeId: `brg-${key}-v6`,
  token,
  underlying: token,
  portal,
  l2Token: l2(byte),
})

const executorFeature = (contracts = {}) => ({
  project: "multistep",
  bridges: {},
  contracts: {
    multiStepExecutor: EXECUTOR,
    ...Object.fromEntries(Object.entries(ADAPTERS).map(([kind, at]) => [`${kind}Adapter`, at])),
    ...contracts,
  },
})

const EXECUTOR_FEATURES = { "fea-multistep-v6": executorFeature() }

const pinnedTo = (features = EXECUTOR_FEATURES) =>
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
            bridge("weth", WETH, WETH_PORTAL, "b2"),
            bridge("wbtc", WBTC, WBTC_PORTAL, "c3"),
            bridge("steakusdc", SHARE, SHARE_PORTAL, "d4"),
          ],
          features,
        },
      ],
    },
    { portal: DAI_PORTAL },
  )

const deployment = (features) => pinnedTo(features).deployment

const ETH = {
  id: "weth",
  portal: WETH_PORTAL,
  base: DAI_PORTAL,
  conversion: "UniswapV3",
  price: { kind: "chainlink", feed: ETH_USD },
  path: [{ fee: 500, token: WETH }],
  maxSlippageBps: 150,
  pairs: [{ fee: 3000, token: WBTC }],
}
const BTC = {
  id: "wbtc",
  portal: WBTC_PORTAL,
  base: DAI_PORTAL,
  conversion: "UniswapV3",
  price: { kind: "chainlink", feed: BTC_USD },
  path: [
    { fee: 500, token: WETH },
    { fee: 3000, token: WBTC.toLowerCase() },
  ],
}
const STEAK = { id: "steakusdc", portal: SHARE_PORTAL, base: DAI_PORTAL, conversion: "Psm" }
const SKY_FEATURE = {
  project: "sky",
  bridges: { dai: "brg-dai-v6", sUsds: "brg-steakusdc-v6" },
  contracts: {
    skyEscrowFactory: "0x00000000000000000000000000000000000000fa",
    skyWithdrawalExecutor: "0x00000000000000000000000000000000000000e5",
  },
}

test("an invest portal is a spot holding on the executor, without a vault and without unknown keys", () => {
  const d = deployment()
  const [dai, weth, wbtc] = d.bridges
  const executor = { id: "fea-multistep-v6", address: EXECUTOR, adapters: ADAPTERS }
  const extra = (hop) => ({ ...hop, x: 1 })
  const btc = {
    ...BTC,
    price: extra(BTC.price),
    path: BTC.path.map(extra),
    pairs: [extra({ fee: 3000, token: WETH })],
  }

  assert.deepEqual(deploymentHoldings(d, [], [ETH, btc]), {
    holdings: [
      {
        id: "weth",
        kind: "spot",
        l2Token: l2("b2"),
        base: dai,
        held: weth,
        terms: "none",
        conversion: "UniswapV3",
        spot: { price: ETH.price, path: ETH.path, maxSlippageBps: 150, pairs: ETH.pairs },
        rail: "executor",
        executor,
      },
      {
        id: "wbtc",
        kind: "spot",
        l2Token: l2("c3"),
        base: dai,
        held: wbtc,
        terms: "none",
        conversion: "UniswapV3",
        spot: {
          price: BTC.price,
          path: BTC.path,
          maxSlippageBps: 200,
          pairs: [{ fee: 3000, token: WETH }],
        },
        rail: "executor",
        executor,
      },
    ],
    rejected: [],
  })
  assert.deepEqual(
    pinnedHoldings(pinnedTo(), undefined, [ETH]).holdings.map((h) => h.id),
    ["weth"],
  )
})

test("an invest portal it cannot use is rejected with its reason, and never hides another", () => {
  const without = (adapter) => ({
    "fea-multistep-v6": executorFeature({ [`${adapter}Adapter`]: ZERO }),
  })
  const cases = [
    [{ ...ETH, id: "fea-multistep-v6" }, "holding.unsupported", "fea-multistep-v6"],
    [{ ...ETH, id: "steakusdc" }, "holding.unsupported", "steakusdc"],
    [{ ...ETH, conversion: "Curve" }, "holding.unsupported", "conversion Curve"],
    [{ ...ETH, portal: SHARE_PORTAL }, "holding.unsupported", `portal ${SHARE_PORTAL}`],
    [{ ...ETH, price: { kind: "pyth", feed: ETH_USD } }, "holding.unsupported", "price pyth"],
    [{ ...ETH, price: undefined }, "holding.unsupported", "price undefined"],
    [{ ...ETH, price: "chainlink" }, "holding.unsupported", "price undefined"],
    ...[undefined, ZERO, "0x123", 7].map((feed) => [
      { ...ETH, price: { kind: "chainlink", feed } },
      "holding.unusableAddress",
      "price",
    ]),
    ...[
      undefined,
      [],
      [{ fee: 500, token: WBTC }],
      [{ fee: 0, token: WETH }],
      [{ fee: 500, token: ZERO }],
      [{ fee: 500, token: 7 }],
      [{ fee: 1_000_000, token: WETH }],
      [null],
      null,
    ].map((path) => [{ ...ETH, path }, "holding.unusableAddress", "path"]),
    [{ ...ETH, conversion: "None" }, "holding.unusableAddress", "path"],
    ...[
      "x",
      [null],
      [{ fee: 3000, token: ZERO }],
      [{ fee: 3000, token: "0x123" }],
      [{ fee: 0, token: WBTC }],
    ].map((pairs) => [{ ...ETH, pairs }, "holding.unusableAddress", "pairs"]),
    ...[0, 10_000, 1.5, "150"].map((bps) => [
      { ...ETH, maxSlippageBps: bps },
      "holding.unsupported",
      `maxSlippageBps ${bps}`,
    ]),
  ]
  for (const [entry, code, detail] of cases) {
    const read = deploymentHoldings(deployment(), [STEAK], [entry, BTC])
    assert.deepEqual(read.rejected, [{ id: entry.id, code, detail }], detail)
    assert.deepEqual(
      read.holdings.map((h) => h.id),
      ["steakusdc", "wbtc"],
      detail,
    )
  }
  const onExecutor = [
    [{}, "holding.noExecutor", "multistep"],
    ...["portalDeposit", "makerPsm", "uniswapV3"].map((adapter) => [
      without(adapter),
      "holding.unusableAddress",
      `fea-multistep-v6 ${adapter}Adapter`,
    ]),
  ]
  for (const [features, code, detail] of onExecutor) {
    assert.deepEqual(deploymentHoldings(deployment(features), [], [ETH]), {
      holdings: [],
      rejected: [{ id: ETH.id, code, detail }],
    })
  }
  // A spot holding with no conversion needs only the deposit adapter.
  const others = Object.keys(ADAPTERS).filter((kind) => kind !== "portalDeposit")
  const depositOnly = executorFeature(
    Object.fromEntries(others.map((kind) => [`${kind}Adapter`, ZERO])),
  )
  const plain = { ...ETH, conversion: "None", path: undefined }
  const bare = deploymentHoldings(deployment({ "fea-multistep-v6": depositOnly }), [], [plain])
  assert.deepEqual(bare.rejected, [])
  assert.deepEqual(bare.holdings[0].spot.path, [])
})

test("a second invest portal under one id is rejected, the first kept", () => {
  const read = deploymentHoldings(deployment(), [], [ETH, { ...BTC, id: "weth" }])
  assert.deepEqual(
    read.holdings.map((h) => h.held.key),
    ["weth"],
  )
  assert.deepEqual(read.rejected, [{ id: "weth", code: "holding.unsupported", detail: "weth" }])
})

test("an invest portal on a Savings feature's token is rejected, even while that feature is", () => {
  const noVaultStep = deployment({
    "fea-multistep-v6": executorFeature({ erc4626Adapter: ZERO }),
  })
  const read = deploymentHoldings(noVaultStep, [STEAK], [{ ...ETH, portal: SHARE_PORTAL }])

  assert.deepEqual(read.holdings, [])
  assert.deepEqual(read.rejected, [
    { id: "steakusdc", code: "holding.unusableAddress", detail: "fea-multistep-v6 erc4626Adapter" },
    { id: "weth", code: "holding.unsupported", detail: `portal ${SHARE_PORTAL}` },
  ])
})

test("an invest portal the deployment lacks, or one without string ids, adds nothing and resolves no executor", () => {
  const twoExecutors = { ...EXECUTOR_FEATURES, "fea-multistep-v7": executorFeature() }
  for (const entry of [
    { ...ETH, portal: GONE_PORTAL },
    { ...ETH, base: GONE_PORTAL },
    { ...ETH, portal: 7 },
    { ...ETH, id: undefined },
    null,
  ]) {
    assert.deepEqual(deploymentHoldings(deployment(twoExecutors), [], [entry]), {
      holdings: [],
      rejected: [],
    })
  }
})

test("invest portals change no Savings holding, and give Sky no executor view without a vault", () => {
  const sky = deployment({ ...EXECUTOR_FEATURES, "fea-sky-v6": SKY_FEATURE })
  const before = deploymentHoldings(sky, [STEAK])
  const after = deploymentHoldings(sky, [STEAK], [ETH])

  assert.deepEqual(after.holdings.slice(0, -1), before.holdings)
  assert.deepEqual(after.rejected, before.rejected)

  const alone = deploymentHoldings(sky, undefined, [ETH])
  assert.deepEqual(
    alone.holdings.map((h) => [h.id, h.executorView]),
    [
      ["fea-sky-v6", undefined],
      ["weth", undefined],
    ],
  )
})

test("the invest catalog holds the spot holdings listed, in profile order, the first per token, and the savings catalog none", () => {
  const read = deploymentHoldings(deployment(), [STEAK], [ETH, BTC, { ...ETH, id: "weth-again" }])
  const ids = (listed) => investCatalog(read, listed).holdings.map((h) => h.id)

  assert.deepEqual(ids(["wbtc", "steakusdc", "gone", "weth-again", "weth"]), ["wbtc", "weth-again"])
  assert.deepEqual(ids(["weth", "wbtc"]), ["weth", "wbtc"])
  assert.deepEqual(ids([]), [])
  assert.deepEqual(ids(undefined), [])
  assert.deepEqual(
    holdingCatalog(read, ["weth", "steakusdc"]).holdings.map((h) => h.id),
    ["steakusdc"],
  )
})

const TERMS = [{ label: "Terms", url: "https://zk.money/terms" }]
const investProfile = ({ entries = [ETH, BTC], ...rest } = {}) => ({
  portals: { main: [DAI_PORTAL], savings: [STEAK], invest: entries },
  holdings: [STEAK.id],
  invest: ["weth", "wbtc"],
  investCopy: { weth: { terms: TERMS }, wbtc: { terms: TERMS } },
  ...rest,
})

test("a profile's invest portals and assets the pinned deployment carries, with terms on mainnet, are no problem", () => {
  const d = deployment()

  assert.deepEqual(profileHoldingsProblems(d, investProfile(), { mainnet: true }), [])
  assert.deepEqual(
    profileHoldingsProblems(d, investProfile({ invest: undefined, investCopy: undefined }), {
      mainnet: true,
    }),
    [],
  )
})

test("an invest portal the pinned deployment lacks or refuses, an asset no portal names, or one listed as a holding, is a problem", () => {
  const cases = [
    [
      { entries: [{ ...ETH, portal: GONE_PORTAL }, BTC] },
      [`invest portal weth's portal ${GONE_PORTAL} is no bridge of v6.0.0`],
    ],
    [
      { entries: [{ ...ETH, base: GONE_PORTAL }, BTC] },
      [`invest portal weth's base ${GONE_PORTAL} is no bridge of v6.0.0`],
    ],
    [
      { entries: [{ ...ETH, conversion: "Curve" }, BTC] },
      ["holding weth is refused: holding.unsupported conversion Curve"],
    ],
    [
      { entries: [ETH, { ...BTC, id: STEAK.id }], invest: ["weth"] },
      [`holding ${STEAK.id} is refused: holding.unsupported ${STEAK.id}`],
    ],
    [{ entries: [ETH] }, ["invest lists wbtc, which portals.invest does not name"]],
    [{ holdings: [STEAK.id, "weth"] }, ["holdings lists weth, an investing asset"]],
    [
      { entries: [{ ...ETH, conversion: "Curve" }, BTC], holdings: [STEAK.id, "weth"] },
      [
        "holding weth is refused: holding.unsupported conversion Curve",
        "holdings lists weth, an investing asset",
      ],
    ],
  ]
  for (const [overrides, problems] of cases) {
    const profile = investProfile(overrides)
    assert.deepEqual(profileHoldingsProblems(deployment(), profile), problems)
    assert.deepEqual(profileHoldingsProblems(deployment(), profile, { mainnet: true }), problems)
  }
  assert.deepEqual(profileHoldingsProblems(deployment({}), investProfile()), [
    "holding steakusdc is refused: holding.noExecutor multistep",
    "holding weth is refused: holding.noExecutor multistep",
    "holding wbtc is refused: holding.noExecutor multistep",
  ])
})

test("on mainnet, a listed asset without a terms link in investCopy is a problem", () => {
  const missing = (id) => `asset ${id} is listed on mainnet with no terms link in investCopy`
  const cases = [
    [{ weth: { terms: TERMS } }, [missing("wbtc")]],
    [{ weth: { terms: TERMS }, wbtc: {} }, [missing("wbtc")]],
    [{ weth: { terms: TERMS }, wbtc: { terms: [] } }, [missing("wbtc")]],
    [undefined, [missing("weth"), missing("wbtc")]],
  ]
  for (const [investCopy, problems] of cases) {
    const profile = investProfile({ investCopy })
    assert.deepEqual(profileHoldingsProblems(deployment(), profile, { mainnet: true }), problems)
    assert.deepEqual(profileHoldingsProblems(deployment(), profile), [])
  }
})
