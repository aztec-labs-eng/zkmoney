import { describe, expect, it } from "vitest"
import { pinnedOxideDeployment } from "@obsidion/core/oxide"
import type { SandboxVault } from "../scripts/lib/sandboxVaults.js"
import { vaultRows } from "../scripts/positions/vaultRows.js"

const DAI = "0x6B175474E89094C44Da98b954EedeAC495271d0F"
const MAIN_PORTAL = "0x1E6142c98D83c8D14b09668d90583E940A646458"
const address = (byte: string) => `0x${byte.repeat(20)}`
const bridge = (bridgeId: string, underlying: string, portal: string, byte: string) => ({
  bridgeId,
  token: DAI,
  underlying,
  portal,
  l2Token: `0x${byte.repeat(32)}`,
  plainWithdrawalExecutor: address(byte),
})
const SHARES = { "svdai": "b1", "sky": "b2", "steakhouse-usdc": "b3", "eth": "b4" } as const
const KINDS: Partial<Record<keyof typeof SHARES, string>> = { eth: "token" }
const featureId = (tag: keyof typeof SHARES) => `fea-${KINDS[tag] ?? "vault"}-${tag}-dep-sandbox`
const feature = (tag: keyof typeof SHARES, conversion: string) => ({
  [featureId(tag)]: {
    project: "position",
    bridges: { main: "brg-dai", position: `brg-${tag}` },
    contracts: {},
    variables: { conversion },
  },
})

const { deployment } = pinnedOxideDeployment(
  {
    schemaVersion: "5",
    deployments: [
      {
        label: "dep-sandbox",
        deployedAt: "2026-10-13T20:24:20.754Z",
        updatedAt: "2026-10-14T20:24:20.754Z",
        chainId: "31337",
        rollupVersion: "1",
        enclaveUrl: "https://enclave.example/rpc",
        feeToken: DAI,
        bridges: [
          bridge("brg-dai", DAI, MAIN_PORTAL, "a1"),
          ...Object.entries(SHARES).map(([tag, byte]) =>
            bridge(`brg-${tag}`, address(byte), address(`c${byte[1]}`), byte),
          ),
        ],
        features: {
          ...feature("svdai", "None"),
          ...feature("sky", "DaiUsds"),
          ...feature("steakhouse-usdc", "Psm"),
          ...feature("eth", "UniswapV3"),
          "fea-multistep-sandbox": {
            project: "multi_step",
            bridges: {},
            contracts: {
              multiStepExecutor: address("e1"),
              erc4626Adapter: address("e2"),
              portalDepositAdapter: address("e3"),
              skyConverterAdapter: address("e4"),
            },
          },
        },
      },
    ],
  },
  { portal: MAIN_PORTAL },
)

const vault = (tag: string, share: SandboxVault["share"], conversion = "None") =>
  ({ tag, name: tag, riskText: "risk", conversion, share } as SandboxVault)

const VAULTS = [
  vault("svdai", { mock: "svDAI" }),
  vault("sky", { bridge: "susds" }, "DaiUsds"),
  vault("steakhouse-usdc", { address: address("b3") as `0x${string}` }, "Psm"),
  { ...vault("eth", { address: address("b4") as `0x${string}` }, "UniswapV3"), kind: "token" },
  vault("aave-dai", { address: address("ad") as `0x${string}` }),
]

const LISTINGS = Object.entries(SHARES).map(([tag, byte]) => ({
  featureId: featureId(tag as keyof typeof SHARES),
  vault: address(byte),
  portal: address(`c${byte[1]}`),
  name: tag,
  riskText: "risk",
}))

describe("vaultRows", () => {
  it("joins each tag with the position the profile lists for it", () => {
    const rows = vaultRows(VAULTS, {
      deployment,
      pinned: { portal: MAIN_PORTAL },
      listings: LISTINGS,
    })
    expect(rows.map((r) => [r.vault.tag, r.summary?.featureId, r.summary?.availability])).toEqual([
      ["svdai", "fea-vault-svdai-dep-sandbox", "ready"],
      ["sky", "fea-vault-sky-dep-sandbox", "ready"],
      ["steakhouse-usdc", "fea-vault-steakhouse-usdc-dep-sandbox", "ready"],
      ["eth", "fea-token-eth-dep-sandbox", "ready"],
      ["aave-dai", undefined, undefined],
    ])
  })

  it("leaves a deployed vault the profile does not list without a position", () => {
    const rows = vaultRows(VAULTS, {
      deployment,
      pinned: { portal: MAIN_PORTAL },
      listings: LISTINGS.slice(1),
    })
    expect(rows[0]?.summary).toBe(undefined)
  })
})
