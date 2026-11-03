import assert from "node:assert/strict"
import { test } from "node:test"
import { pinnedOxideDeployment, positionFeatures } from "../../dist/oxide/index.js"

const DAI = "0x6B175474E89094C44Da98b954EedeAC495271d0F"
const VAULT = "0x00000000000000000000000000000000000000b1"
const WETH = "0x00000000000000000000000000000000000000e7"
const DAI_PORTAL = "0x1E6142c98D83c8D14b09668d90583E940A646458"
const VAULT_PORTAL = "0x2E6142c98D83c8D14b09668d90583E940A646458"
const WETH_PORTAL = "0x3E6142c98D83c8D14b09668d90583E940A646458"
const FACTORY = "0x00000000000000000000000000000000000000fa"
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
  contracts: { positionEscrowFactory: FACTORY },
  variables: { conversion: "DaiUsds" },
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

const read = (features) =>
  positionFeatures(pinnedOxideDeployment(manifest(features), { portal: DAI_PORTAL }).deployment)

test("a vault and a token position read with their bridges, factory and conversion", () => {
  const { positions, rejected } = read({
    "fea-vault-morpho-v6": vaultFeature(),
    "fea-token-weth-v6": vaultFeature({
      bridges: { main: "brg-dai-v6", position: "brg-weth-v6" },
      variables: { conversion: "UniswapV3" },
    }),
  })

  assert.deepEqual(rejected, [])
  assert.deepEqual(
    positions.map((p) => [
      p.id,
      p.kind,
      p.conversion,
      p.main.portal,
      p.position.portal,
      p.position.underlying,
      p.positionEscrowFactory,
    ]),
    [
      ["fea-vault-morpho-v6", "vault", "DaiUsds", DAI_PORTAL, VAULT_PORTAL, VAULT, FACTORY],
      ["fea-token-weth-v6", "token", "UniswapV3", DAI_PORTAL, WETH_PORTAL, WETH, FACTORY],
    ],
  )
})

test("a malformed position is rejected with its reason beside a good one", () => {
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
    [
      "fea-vault-a-v6",
      vaultFeature({ contracts: { positionEscrowFactory: `0x${"0".repeat(40)}` } }),
      "unusable-address",
      "positionEscrowFactory",
    ],
    ["fea-lend-a-v6", vaultFeature(), "unknown-kind", "fea-lend-a-v6"],
  ]
  for (const [id, bad, problem, detail] of cases) {
    const { positions, rejected } = read({ [id]: bad, "fea-vault-good-v6": vaultFeature() })

    assert.deepEqual(
      positions.map((p) => p.id),
      ["fea-vault-good-v6"],
    )
    assert.deepEqual(rejected, [{ id, problem, detail }])
  }
})

test("a conversion outside the contract's set is rejected", () => {
  const { positions, rejected } = read({
    "fea-vault-a-v6": vaultFeature({ variables: { conversion: "Curve" } }),
  })

  assert.deepEqual(positions, [])
  assert.deepEqual(rejected, [
    { id: "fea-vault-a-v6", problem: "unknown-conversion", detail: "Curve" },
  ])
})
