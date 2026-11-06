import assert from "node:assert/strict"
import { test } from "node:test"
import { multiStepFeature, pinnedOxideDeployment, holdingFeatures } from "../../dist/oxide/index.js"

const DAI = "0x6B175474E89094C44Da98b954EedeAC495271d0F"
const VAULT = "0x00000000000000000000000000000000000000b1"
const WETH = "0x00000000000000000000000000000000000000e7"
const DAI_PORTAL = "0x1E6142c98D83c8D14b09668d90583E940A646458"
const VAULT_PORTAL = "0x2E6142c98D83c8D14b09668d90583E940A646458"
const WETH_PORTAL = "0x3E6142c98D83c8D14b09668d90583E940A646458"
const FACTORY = "0x00000000000000000000000000000000000000fa"
const EXECUTOR = {
  multiStepExecutor: "0x00000000000000000000000000000000000000e1",
  erc4626Adapter: "0x00000000000000000000000000000000000000e2",
  portalDepositAdapter: "0x00000000000000000000000000000000000000e3",
  skyConverterAdapter: "0x00000000000000000000000000000000000000e4",
}
const l2 = (byte) => `0x${byte.repeat(32)}`

const bridge = (id, token, underlying, portal, byte) => ({
  bridgeId: id,
  token,
  underlying,
  portal,
  l2Token: l2(byte),
  plainWithdrawalExecutor: `0x${byte.repeat(20)}`,
})

const vaultFeature = (overrides = {}) => ({
  project: "position",
  bridges: { main: "brg-dai-v6", position: "brg-vault-v6" },
  contracts: {},
  variables: { conversion: "DaiUsds" },
  ...overrides,
})

const multiStep = (contracts = EXECUTOR) => ({ project: "multi_step", bridges: {}, contracts })

const SKY_EXECUTOR = "0x00000000000000000000000000000000000000e5"
const skyFeature = (overrides = {}) => ({
  project: "sky",
  bridges: { sUsds: "brg-vault-v6", dai: "brg-dai-v6" },
  contracts: { skyEscrowFactory: FACTORY, skyWithdrawalExecutor: SKY_EXECUTOR },
  variables: {},
  ...overrides,
})

const manifest = (features) => ({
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
        bridge("brg-dai-v6", DAI, DAI, DAI_PORTAL, "a1"),
        bridge("brg-vault-v6", DAI, VAULT, VAULT_PORTAL, "b2"),
        bridge("brg-weth-v6", WETH, WETH, WETH_PORTAL, "c3"),
      ],
      features: {
        "fea-swap-v6": {
          project: "swap",
          bridges: { usdc: "brg-dai-v6" },
          contracts: { swapEscrowFactory: FACTORY },
        },
        ...features,
      },
    },
  ],
})

const deployment = (features) =>
  pinnedOxideDeployment(manifest(features), { portal: DAI_PORTAL }).deployment

const read = (features) =>
  holdingFeatures(deployment({ "fea-multistep-v6": multiStep(), ...features }))

test("yield and spot holdings read their bridges and conversion; contracts are ignored", () => {
  const { holdings, rejected } = read({
    "fea-vault-morpho-v6": vaultFeature(),
    "fea-token-weth-v6": vaultFeature({
      bridges: { main: "brg-dai-v6", position: "brg-weth-v6" },
      contracts: { positionEscrowFactory: FACTORY },
      variables: { conversion: "UniswapV3" },
    }),
  })

  assert.deepEqual(rejected, [])
  assert.deepEqual(
    holdings.map((p) => [
      p.id,
      p.kind,
      p.conversion,
      p.base.portal,
      p.held.portal,
      p.held.underlying,
      p.kind === "yield" ? p.terms : undefined,
    ]),
    [
      ["fea-vault-morpho-v6", "yield", "DaiUsds", DAI_PORTAL, VAULT_PORTAL, VAULT, "erc4626"],
      ["fea-token-weth-v6", "spot", "UniswapV3", DAI_PORTAL, WETH_PORTAL, WETH, undefined],
    ],
  )
})

test("a sky feature reads as a yield holding on the escrow rail, needing no executor", () => {
  const { holdings, rejected } = holdingFeatures(
    deployment({ "fea-sky-v6": skyFeature(), "fea-vault-a-v6": vaultFeature() }),
  )

  assert.deepEqual(rejected, [
    { id: "fea-vault-a-v6", problem: "missing-executor", detail: "multi_step" },
  ])
  assert.deepEqual(holdings, [
    {
      id: "fea-sky-v6",
      kind: "yield",
      terms: "erc4626",
      conversion: "DaiUsds",
      base: holdings[0].base,
      held: holdings[0].held,
      rail: "skyEscrow",
      escrow: { factory: FACTORY, withdrawalExecutor: SKY_EXECUTOR },
    },
  ])
  assert.deepEqual([holdings[0].base.portal, holdings[0].held.portal], [DAI_PORTAL, VAULT_PORTAL])
  assert.equal(read({ "fea-vault-morpho-v6": vaultFeature() }).holdings[0].rail, "executor")
})

test("a sky feature without a bridge in a role or a usable contract is rejected", () => {
  const cases = [
    [skyFeature({ bridges: { sUsds: "brg-vault-v6" } }), "missing-role", "dai"],
    [
      skyFeature({ bridges: { sUsds: "brg-vault-v5", dai: "brg-dai-v6" } }),
      "unknown-bridge",
      "sUsds brg-vault-v5",
    ],
    [
      skyFeature({ contracts: { skyWithdrawalExecutor: SKY_EXECUTOR } }),
      "unusable-address",
      "skyEscrowFactory",
    ],
    [
      skyFeature({
        contracts: { skyEscrowFactory: FACTORY, skyWithdrawalExecutor: `0x${"0".repeat(40)}` },
      }),
      "unusable-address",
      "skyWithdrawalExecutor",
    ],
  ]
  for (const [bad, problem, detail] of cases) {
    const { holdings, rejected } = read({ "fea-sky-v6": bad, "fea-vault-good-v6": vaultFeature() })
    assert.deepEqual(
      holdings.map((p) => p.id),
      ["fea-vault-good-v6"],
    )
    assert.deepEqual(rejected, [{ id: "fea-sky-v6", problem, detail }])
  }
})

test("a malformed holding is rejected with its reason beside a good one", () => {
  const cases = [
    [
      "fea-vault-a-v6",
      vaultFeature({ bridges: { main: "brg-dai-v6" } }),
      "missing-role",
      "position",
    ],
    [
      "fea-vault-a-v6",
      vaultFeature({ bridges: { main: "brg-dai-v6", position: "brg-vault-v5" } }),
      "unknown-bridge",
      "position brg-vault-v5",
    ],
    ["fea-lend-a-v6", vaultFeature(), "unknown-kind", "fea-lend-a-v6"],
  ]
  for (const [id, bad, problem, detail] of cases) {
    const { holdings, rejected } = read({ [id]: bad, "fea-vault-good-v6": vaultFeature() })

    assert.deepEqual(
      holdings.map((p) => p.id),
      ["fea-vault-good-v6"],
    )
    assert.deepEqual(rejected, [{ id, problem, detail }])
  }
})

test("a spot holding reads its feed and pools, and is rejected for an unusable one", () => {
  const feed = "0x5f4eC3Df9cbd43714FE2740f5E3616155c5b8419"
  const weth = (priceFeed, path = "500", pairs) =>
    vaultFeature({
      bridges: { main: "brg-dai-v6", position: "brg-weth-v6" },
      variables: { conversion: "UniswapV3", priceFeed, path, ...(pairs ? { pairs } : {}) },
    })
  const { holdings, rejected } = read({
    "fea-token-eth-v6": weth(feed),
    "fea-token-bad-v6": weth("0x00"),
    "fea-token-hops-v6": weth(feed, `3000:${WETH}:500`),
    "fea-token-nopath-v6": weth(feed, "500:"),
    "fea-token-pairs-v6": weth(feed, "500", `${WETH}:500,${feed}:3000`),
    "fea-token-nopairs-v6": weth(feed, "500", `${WETH}:500,`),
  })

  assert.deepEqual(
    holdings.map((p) => [p.id, p.feed, p.pair.path, p.pair.direct]),
    [
      ["fea-token-eth-v6", feed, "500", undefined],
      ["fea-token-hops-v6", feed, `3000:${WETH}:500`, undefined],
      ["fea-token-pairs-v6", feed, "500", `${WETH}:500,${feed}:3000`],
    ],
  )
  assert.deepEqual(rejected, [
    { id: "fea-token-bad-v6", problem: "unusable-address", detail: "priceFeed" },
    { id: "fea-token-nopath-v6", problem: "unusable-variable", detail: "path 500:" },
    { id: "fea-token-nopairs-v6", problem: "unusable-variable", detail: `pairs ${WETH}:500,` },
  ])
})

test("a conversion outside the contract's set is rejected", () => {
  const { holdings, rejected } = read({
    "fea-vault-a-v6": vaultFeature({ variables: { conversion: "Curve" } }),
  })

  assert.deepEqual(holdings, [])
  assert.deepEqual(rejected, [
    { id: "fea-vault-a-v6", problem: "unknown-conversion", detail: "Curve" },
  ])
})

test("a yield holding needs the executor feature; a spot holding reads without it", () => {
  const { holdings, rejected } = holdingFeatures(
    deployment({
      "fea-vault-a-v6": vaultFeature(),
      "fea-token-weth-v6": vaultFeature({
        bridges: { main: "brg-dai-v6", position: "brg-weth-v6" },
      }),
    }),
  )

  assert.deepEqual(
    holdings.map((p) => p.id),
    ["fea-token-weth-v6"],
  )
  assert.deepEqual(rejected, [
    { id: "fea-vault-a-v6", problem: "missing-executor", detail: "multi_step" },
  ])
})

test("the executor feature reads its executor and every <kind>Adapter contract by kind", () => {
  const contracts = { ...EXECUTOR, wethAdapter: "0x00000000000000000000000000000000000000e5" }
  assert.deepEqual(multiStepFeature(deployment({ "fea-multistep-v6": multiStep(contracts) })), {
    executor: {
      id: "fea-multistep-v6",
      multiStepExecutor: EXECUTOR.multiStepExecutor,
      adapters: {
        erc4626: EXECUTOR.erc4626Adapter,
        portalDeposit: EXECUTOR.portalDepositAdapter,
        skyConverter: EXECUTOR.skyConverterAdapter,
        weth: contracts.wethAdapter,
      },
    },
    rejected: [],
  })
  const required = { ...EXECUTOR }
  delete required.skyConverterAdapter
  assert.equal(
    multiStepFeature(deployment({ "fea-multistep-v6": multiStep(required) })).executor?.adapters
      .skyConverter,
    undefined,
  )
})

test("an executor feature missing a required contract, or with an unusable adapter, is rejected, and so are the yield holdings it serves", () => {
  const without = (name) => Object.fromEntries(Object.entries(EXECUTOR).filter(([n]) => n !== name))
  for (const [contracts, detail] of [
    [without("erc4626Adapter"), "erc4626Adapter"],
    [without("multiStepExecutor"), "multiStepExecutor"],
    [{ ...EXECUTOR, skyConverterAdapter: "0x12" }, "skyConverterAdapter"],
  ]) {
    assert.deepEqual(multiStepFeature(deployment({ "fea-multistep-v6": multiStep(contracts) })), {
      executor: undefined,
      rejected: [{ id: "fea-multistep-v6", problem: "unusable-address", detail }],
    })
  }
  const partial = { ...EXECUTOR }
  delete partial.portalDepositAdapter
  const features = { "fea-multistep-v6": multiStep(partial), "fea-vault-a-v6": vaultFeature() }
  assert.deepEqual(holdingFeatures(deployment(features)).rejected, [
    { id: "fea-vault-a-v6", problem: "missing-executor", detail: "multi_step" },
  ])
})

test("two executor features reject both", () => {
  const { executor, rejected } = multiStepFeature(
    deployment({ "fea-multistep-v6": multiStep(), "fea-multistep-v7": multiStep() }),
  )

  assert.equal(executor, undefined)
  assert.deepEqual(
    rejected.map((r) => [r.id, r.problem]),
    [
      ["fea-multistep-v6", "duplicate-feature"],
      ["fea-multistep-v7", "duplicate-feature"],
    ],
  )
})
