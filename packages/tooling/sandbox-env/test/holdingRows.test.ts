import { describe, expect, it } from "vitest"
import { holdingFeatureId, pinnedOxideDeployment } from "@obsidion/core/oxide"
import type { ConversionKind } from "@obsidion/core/oxide"
import type { HoldingListing } from "@obsidion/front-core/holdings"
import type { SandboxHolding, SandboxYieldHolding } from "../scripts/lib/sandboxHoldings.js"
import { holdingRows } from "../scripts/holdings/holdingRows.js"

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
const KINDS: Partial<Record<keyof typeof SHARES, "spot">> = { eth: "spot" }
const kindOf = (tag: keyof typeof SHARES) => KINDS[tag] ?? "yield"
const featureId = (tag: keyof typeof SHARES) => holdingFeatureId(kindOf(tag), tag, "dep-sandbox")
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

const vault = (
  tag: string,
  share: SandboxYieldHolding["share"],
  conversion: ConversionKind = "None",
): SandboxHolding => ({
  kind: "yield",
  tag,
  name: tag,
  riskText: "risk",
  terms: "erc4626",
  conversion,
  share,
})

const HOLDINGS: SandboxHolding[] = [
  vault("svdai", { mock: "svDAI" }),
  vault("sky", { bridge: "susds" }, "DaiUsds"),
  vault("steakhouse-usdc", { address: address("b3") as `0x${string}` }, "Psm"),
  {
    kind: "spot",
    tag: "eth",
    name: "eth",
    riskText: "risk",
    conversion: "UniswapV3",
    token: address("b4") as `0x${string}`,
    pair: {},
  },
  vault("aave-dai", { address: address("ad") as `0x${string}` }),
]

const LISTINGS: HoldingListing[] = Object.entries(SHARES).map(([tag, byte]) => ({
  kind: kindOf(tag as keyof typeof SHARES),
  featureId: featureId(tag as keyof typeof SHARES),
  held: address(byte),
  portal: address(`c${byte[1]}`),
  name: tag,
  riskText: "risk",
}))

describe("holdingRows", () => {
  it("joins each tag with the holding the profile lists for it", () => {
    const rows = holdingRows(HOLDINGS, {
      deployment,
      pinned: { portal: MAIN_PORTAL },
      listings: LISTINGS,
    })
    expect(rows.map((r) => [r.holding.tag, r.summary?.featureId, r.summary?.availability])).toEqual(
      [
        ["svdai", "fea-vault-svdai-dep-sandbox", "ready"],
        ["sky", "fea-vault-sky-dep-sandbox", "ready"],
        ["steakhouse-usdc", "fea-vault-steakhouse-usdc-dep-sandbox", "ready"],
        ["eth", "fea-token-eth-dep-sandbox", "ready"],
        ["aave-dai", undefined, undefined],
      ],
    )
  })

  it("leaves a deployed holding the profile does not list without a summary", () => {
    const rows = holdingRows(HOLDINGS, {
      deployment,
      pinned: { portal: MAIN_PORTAL },
      listings: LISTINGS.slice(1),
    })
    expect(rows[0]?.summary).toBe(undefined)
  })
})
