import assert from "node:assert/strict"
import { test } from "node:test"
import {
  deploymentHoldings,
  deploymentMultiStepExecutor,
  holdingCatalog,
  pinnedOxideDeployment,
  profileHoldingsProblems,
  unwordedHoldings,
} from "../../dist/oxide/index.js"

const DAI = "0x6B175474E89094C44Da98b954EedeAC495271d0F"
const SUSDS = "0xa3931d71877C0E7a3148CB7Eb4463524FEc27fbD"
const DAI_PORTAL = "0x1E6142c98D83c8D14b09668d90583E940A646458"
const SUSDS_PORTAL = "0x2E6142c98D83c8D14b09668d90583E940A646458"
const SHARE = "0xbeef088055857739C12CD3765F20b7679Def0f51"
const SHARE_PORTAL = "0x3E6142c98D83c8D14b09668d90583E940A646458"
const FACTORY = "0x00000000000000000000000000000000000000fa"
const ZERO = `0x${"0".repeat(40)}`
const l2 = (byte) => `0x${byte.repeat(32)}`

const bridge = (key, token, portal, byte) => ({
  key,
  bridgeId: `brg-${key}-v6`,
  token,
  underlying: token,
  portal,
  l2Token: l2(byte),
})

const EXECUTOR = "0x00000000000000000000000000000000000000e7"
const ADAPTERS = {
  erc4626: "0x0000000000000000000000000000000000000ad1",
  portalDeposit: "0x0000000000000000000000000000000000000ad2",
  skyConverter: "0x0000000000000000000000000000000000000ad3",
  makerPsm: "0x0000000000000000000000000000000000000ad4",
  uniswapV3: "0x0000000000000000000000000000000000000ad5",
}

const executorFeature = (contracts = {}) => ({
  project: "multistep",
  bridges: {},
  contracts: {
    multiStepExecutor: EXECUTOR,
    ...Object.fromEntries(Object.entries(ADAPTERS).map(([kind, at]) => [`${kind}Adapter`, at])),
    ...contracts,
  },
})

const vaultFeature = (
  conversion = "Psm",
  bridges = { main: "brg-dai-v6", position: "brg-steakusdc-v6" },
) => ({ project: "position", bridges, contracts: {}, variables: { conversion } })

/** Sky's savings: sUSDS shares over DAI. */
const skyVault = () => vaultFeature("DaiUsds", { main: "brg-dai-v6", position: "brg-susds-v6" })

const deployment = (features) =>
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
    },
    { portal: DAI_PORTAL },
  ).deployment

test("a deployment without a vault feature has no holdings", () => {
  const none = { holdings: [], rejected: [] }
  assert.deepEqual(deploymentHoldings(deployment({})), none)
  assert.deepEqual(deploymentHoldings({ ...deployment({}), features: undefined }), none)
  // An executor no vault needs is not checked.
  const unused = { "fea-multistep-v6": executorFeature({ multiStepExecutor: ZERO }) }
  assert.deepEqual(deploymentHoldings(deployment(unused)), none)
})

test("the catalog holds the listed holdings in profile order, the first listed per token in any hex case", () => {
  const { holdings } = deploymentHoldings(
    deployment({ "fea-multistep-v6": executorFeature(), "fea-vault-susds-v6": skyVault() }),
  )
  const [sky] = holdings
  const other = { ...sky, id: "fea-vault-susds-v5", l2Token: l2("c3") }
  const upper = { ...sky, id: "fea-vault-susds-v7", l2Token: `0x${"B2".repeat(32)}` }
  const all = { holdings: [sky, other, upper], rejected: [] }

  assert.deepEqual(holdingCatalog(all, [other.id, "fea-gone-v6", upper.id, sky.id]), {
    holdings: [other, upper],
  })
  assert.deepEqual(holdingCatalog(all, []), { holdings: [] })
  assert.deepEqual(holdingCatalog(all), { holdings: [] })
})

test("a vault feature is a yield holding with its bridges bound by role and the deployment's executor and adapters", () => {
  const d = deployment({
    "fea-multistep-v6": executorFeature({ lifiIntentAdapter: ZERO }),
    "fea-vault-steakusdc-v6": vaultFeature(),
  })
  const [dai, , share] = d.bridges

  assert.deepEqual(deploymentHoldings(d), {
    holdings: [
      {
        id: "fea-vault-steakusdc-v6",
        kind: "yield",
        l2Token: l2("c3"),
        base: dai,
        held: share,
        terms: "erc4626",
        conversion: "Psm",
        executor: { id: "fea-multistep-v6", address: EXECUTOR, adapters: ADAPTERS },
      },
    ],
    rejected: [],
  })
})

test("a vault feature it cannot use is rejected with its reason", () => {
  const executor = { "fea-multistep-v6": executorFeature() }
  const without = (adapter) => ({
    "fea-multistep-v6": executorFeature({ [`${adapter}Adapter`]: ZERO }),
  })
  const cases = [
    [
      executor,
      vaultFeature("Psm", { position: "brg-steakusdc-v6" }),
      "holding.missingRole",
      "main",
    ],
    [
      executor,
      vaultFeature("Psm", { main: "brg-dai-v6", position: "brg-gone-v6" }),
      "holding.unknownBridge",
      "position brg-gone-v6",
    ],
    [executor, vaultFeature("Curve"), "holding.unsupported", "conversion Curve"],
    [{}, vaultFeature(), "holding.noExecutor", "multistep"],
    ...["erc4626", "portalDeposit", "makerPsm", "uniswapV3"].map((adapter) => [
      without(adapter),
      vaultFeature(),
      "holding.unusableAddress",
      `fea-multistep-v6 ${adapter}Adapter`,
    ]),
    [
      without("skyConverter"),
      vaultFeature("DaiUsds"),
      "holding.unusableAddress",
      "fea-multistep-v6 skyConverterAdapter",
    ],
  ]
  for (const [features, feature, code, detail] of cases) {
    assert.deepEqual(
      deploymentHoldings(deployment({ ...features, "fea-vault-steakusdc-v6": feature })),
      { holdings: [], rejected: [{ id: "fea-vault-steakusdc-v6", code, detail }] },
    )
  }
  // A vault with no conversion to step through needs only the terms' and the deposit's adapters.
  const plain = deploymentHoldings(
    deployment({ ...without("makerPsm"), "fea-vault-steakusdc-v6": vaultFeature("None") }),
  )
  assert.deepEqual(plain.rejected, [])
})

test("a vault feature under another id names no kind the wallet reads", () => {
  const read = deploymentHoldings(
    deployment({ "fea-multistep-v6": executorFeature(), "fea-token-eth-v6": vaultFeature() }),
  )
  assert.deepEqual(read, {
    holdings: [],
    rejected: [{ id: "fea-token-eth-v6", code: "holding.unsupported", detail: "fea-token-eth-v6" }],
  })
})

test("an executor feature it cannot use is rejected, and so is each vault that needs it", () => {
  const broken = deploymentHoldings(
    deployment({
      "fea-multistep-v6": executorFeature({ multiStepExecutor: ZERO }),
      "fea-vault-steakusdc-v6": vaultFeature(),
    }),
  )
  assert.deepEqual(broken, {
    holdings: [],
    rejected: [
      { id: "fea-multistep-v6", code: "holding.unusableAddress", detail: "multiStepExecutor" },
      { id: "fea-vault-steakusdc-v6", code: "holding.noExecutor", detail: "fea-multistep-v6" },
    ],
  })

  const two = deploymentHoldings(
    deployment({
      "fea-multistep-v6": executorFeature(),
      "fea-multistep-v6b": executorFeature(),
      "fea-vault-steakusdc-v6": vaultFeature(),
    }),
  )
  const ids = "fea-multistep-v6, fea-multistep-v6b"
  assert.deepEqual(two, {
    holdings: [],
    rejected: [
      { id: "fea-multistep-v6", code: "holding.duplicateExecutor", detail: ids },
      { id: "fea-multistep-v6b", code: "holding.duplicateExecutor", detail: ids },
      { id: "fea-vault-steakusdc-v6", code: "holding.noExecutor", detail: ids },
    ],
  })
})

test("one bad feature never hides another", () => {
  const { holdings, rejected } = deploymentHoldings(
    deployment({
      "fea-multistep-v6": executorFeature({ skyConverterAdapter: ZERO }),
      "fea-vault-susds-v6": skyVault(),
      "fea-vault-steakusdc-v6": vaultFeature(),
    }),
  )
  assert.deepEqual(
    holdings.map((h) => h.id),
    ["fea-vault-steakusdc-v6"],
  )
  assert.deepEqual(rejected, [
    {
      id: "fea-vault-susds-v6",
      code: "holding.unusableAddress",
      detail: "fea-multistep-v6 skyConverterAdapter",
    },
  ])
})

test("a deployment's executor is its one usable multistep feature, with no vault beside it", () => {
  const executor = (features) => deploymentMultiStepExecutor(deployment(features).features ?? [])
  assert.deepEqual(executor({ "fea-multistep-v6": executorFeature() }), {
    id: "fea-multistep-v6",
    address: EXECUTOR,
    adapters: ADAPTERS,
  })
  const recoveryEscrowFactory = "0x00000000000000000000000000000000000000ef"
  assert.equal(
    executor({ "fea-multistep-v6": executorFeature({ recoveryEscrowFactory }) })
      .recoveryEscrowFactory,
    recoveryEscrowFactory,
  )
  for (const features of [
    {},
    { "fea-multistep-v6": executorFeature({ multiStepExecutor: ZERO }) },
    { "fea-multistep-v6": executorFeature(), "fea-multistep-v6b": executorFeature() },
  ]) {
    assert.equal(executor(features), undefined)
  }
})

const STEAK = { id: "steakusdc", portal: SHARE_PORTAL, base: DAI_PORTAL, conversion: "Psm" }
const SKY = { id: "fea-sky-v6", portal: SUSDS_PORTAL, base: DAI_PORTAL, conversion: "DaiUsds" }
/** The feature some manifests carry under {@link SKY}'s id, which is no vault feature. */
const RETIRED_SKY = {
  project: "sky",
  bridges: { dai: "brg-dai-v6", sUsds: "brg-susds-v6" },
  contracts: { skyEscrowFactory: FACTORY },
}

test("a savings portal the profile names is the holding a manifest vault feature would be, under its id", () => {
  const executor = { "fea-multistep-v6": executorFeature() }
  const listed = deploymentHoldings(
    deployment({ ...executor, "fea-vault-steakusdc-v6": vaultFeature() }),
  )
  const named = deploymentHoldings(deployment(executor), [
    { ...STEAK, portal: SHARE_PORTAL.toLowerCase() },
  ])

  const flat = ({ holdings }) => holdings.map((h) => ({ ...h, base: h.base.id, held: h.held.id }))
  assert.deepEqual(named.rejected, [])
  assert.deepEqual(flat(named), [{ ...flat(listed)[0], id: "steakusdc" }])
})

test("a savings portal is checked like a vault feature", () => {
  const bare = deployment({})
  assert.deepEqual(deploymentHoldings(bare, [STEAK]), {
    holdings: [],
    rejected: [{ id: "steakusdc", code: "holding.noExecutor", detail: "multistep" }],
  })
  assert.deepEqual(
    deploymentHoldings(deployment({ "fea-multistep-v6": executorFeature() }), [
      { ...STEAK, conversion: "Curve" },
    ]).rejected,
    [{ id: "steakusdc", code: "holding.unsupported", detail: "conversion Curve" }],
  )
})

test("a savings portal the deployment lacks adds no holding", () => {
  const gone = { ...STEAK, portal: "0x4E6142c98D83c8D14b09668d90583E940A646458" }
  assert.deepEqual(deploymentHoldings(deployment({}), [gone]), { holdings: [], rejected: [] })
})

test("Sky savings the profile names are a holding with or without a manifest feature of their id", () => {
  const executor = { "fea-multistep-v6": executorFeature() }
  for (const features of [executor, { ...executor, [SKY.id]: RETIRED_SKY }]) {
    const { holdings, rejected } = deploymentHoldings(deployment(features), [SKY])

    assert.deepEqual(rejected, [])
    assert.deepEqual(
      holdings.map((h) => [h.id, h.l2Token, h.base.portal, h.conversion]),
      [[SKY.id, l2("b2"), DAI_PORTAL, "DaiUsds"]],
    )
  }
})

test("a savings portal that names a vault feature keeps that holding, and is rejected when their portals differ", () => {
  const id = "fea-vault-susds-v6"
  const d = deployment({ "fea-multistep-v6": executorFeature(), [id]: skyVault() })
  const own = deploymentHoldings(d)

  assert.deepEqual(deploymentHoldings(d, [{ ...SKY, id }]), own)
  for (const [field, portal] of [
    ["base", SHARE_PORTAL],
    ["portal", SHARE_PORTAL],
  ]) {
    const off = deploymentHoldings(d, [{ ...SKY, id, [field]: portal }])
    assert.deepEqual(off.holdings, own.holdings)
    assert.deepEqual(off.rejected, [
      { id, code: "holding.unknownBridge", detail: `${field} ${portal}` },
    ])
  }
})

test("a vault whose base is another holding's held token keeps its own line", () => {
  const all = deploymentHoldings(deployment({ "fea-multistep-v6": executorFeature() }), [
    SKY,
    { ...STEAK, base: SUSDS_PORTAL, conversion: "None" },
  ])
  const [sky, vault] = all.holdings

  assert.equal(vault.base, sky.held)
  assert.deepEqual(holdingCatalog(all, [SKY.id, STEAK.id]).holdings, [sky, vault])
})

test("a profile's portals and holdings that the pinned deployment carries pass", () => {
  const d = deployment({ "fea-multistep-v6": executorFeature() })
  const portals = { main: [DAI_PORTAL], savings: [SKY, STEAK] }

  assert.deepEqual(profileHoldingsProblems(d, { portals, holdings: [SKY.id, STEAK.id] }), [])
  assert.deepEqual(profileHoldingsProblems(d, {}), [])
})

test("a profile's portal the pinned deployment lacks, or a holding it does not hold, is a problem", () => {
  const gone = "0x4E6142c98D83c8D14b09668d90583E940A646458"
  const d = deployment({ "fea-multistep-v6": executorFeature() })
  const portals = { main: [DAI_PORTAL, gone], savings: [SKY, { ...STEAK, base: gone }] }

  assert.deepEqual(profileHoldingsProblems(d, { portals, holdings: [SKY.id, "fea-swap-v6"] }), [
    `portals.main ${gone} is no bridge of v6.0.0`,
    `savings portal steakusdc's base ${gone} is no bridge of v6.0.0`,
    "holding fea-swap-v6 is no holding of v6.0.0",
  ])
})

test("a savings portal on a deployment with no executor is a problem", () => {
  const portals = { main: [DAI_PORTAL], savings: [STEAK] }

  assert.deepEqual(profileHoldingsProblems(deployment({}), { portals }), [
    "holding steakusdc is refused: holding.noExecutor multistep",
  ])
})

test("a holding the profile lists with no words in holdingCopy is unworded", () => {
  const holdings = [SKY.id, STEAK.id]
  const words = { [SKY.id]: {} }

  assert.deepEqual(unwordedHoldings({ holdings }), holdings)
  assert.deepEqual(unwordedHoldings({ holdings, holdingCopy: words }), [STEAK.id])
  assert.deepEqual(unwordedHoldings({ holdingCopy: words }), [])
})
