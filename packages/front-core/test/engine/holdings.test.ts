import { describe, expect, it } from "vitest"
import { pinnedOxideDeployment } from "@obsidion/core/oxide"
import { createHoldings, memoryStore, holdingCatalog, selectHoldings } from "../../src"
import type { BalanceRecords, HoldingCatalog, HoldingListing } from "../../src"

const DAI = "0x6B175474E89094C44Da98b954EedeAC495271d0F"
const SUSDS = "0x00000000000000000000000000000000000000d2"
const VAULT = "0x00000000000000000000000000000000000000b1"
const DAI_PORTAL = "0x1E6142c98D83c8D14b09668d90583E940A646458"
const SUSDS_PORTAL = "0x2E6142c98D83c8D14b09668d90583E940A646458"
const VAULT_PORTAL = "0x3E6142c98D83c8D14b09668d90583E940A646458"
const WETH = "0x00000000000000000000000000000000000000f1"
const WETH_PORTAL = "0x5E6142c98D83c8D14b09668d90583E940A646458"
const ETH_VAULT = "0x00000000000000000000000000000000000000b3"
const ETH_VAULT_PORTAL = "0x6E6142c98D83c8D14b09668d90583E940A646458"
const ETH_FEED = "0x00000000000000000000000000000000000000fe"
const SKY_FACTORY = "0x00000000000000000000000000000000000000fa"
const MULTI_STEP = {
  multiStepExecutor: "0x00000000000000000000000000000000000000e1",
  erc4626Adapter: "0x00000000000000000000000000000000000000e2",
  portalDepositAdapter: "0x00000000000000000000000000000000000000e3",
  skyConverterAdapter: "0x00000000000000000000000000000000000000e4",
}
const l2 = (byte: string) => `0x${byte.repeat(32)}`
const SUSDS_L2 = l2("b2")
const VAULT_L2 = l2("c3")
const SCOPE = "sandbox:alice"

const bridge = (id: string, underlying: string, portal: string, byte: string) => ({
  bridgeId: id,
  token: DAI,
  underlying,
  portal,
  l2Token: l2(byte),
  plainWithdrawalExecutor: `0x${byte.repeat(20)}`,
})

/** A WETH spot holding on Main, and an ETH yield holding on it, or on `ethBase`. */
const ETH_FEATURES = (ethBase = "brg-weth-v6") => ({
  "fea-token-weth-v6": {
    project: "position",
    bridges: { main: "brg-dai-v6", position: "brg-weth-v6" },
    contracts: {},
    variables: { conversion: "None", priceFeed: ETH_FEED },
  },
  "fea-vault-eth-v6": {
    project: "position",
    bridges: { main: ethBase, position: "brg-ethv-v6" },
    contracts: {},
    variables: { conversion: "None" },
  },
})

/** Shaped as oxide's v6 releases: features keyed by id, beside features of other projects. */
const deployment = (
  sky: Record<string, string> = { main: "brg-dai-v6", position: "brg-susds-v6" },
  extra: Record<string, object> = {},
) =>
  pinnedOxideDeployment(
    {
      schemaVersion: "5",
      deployments: [
        {
          label: "dep-v6",
          deployedAt: "2026-10-13T20:24:20.754Z",
          updatedAt: "2026-10-14T20:24:20.754Z",
          chainId: "1",
          rollupVersion: "2934756905",
          enclaveUrl: "https://enclave.example/rpc",
          feeToken: DAI,
          bridges: [
            bridge("brg-dai-v6", DAI, DAI_PORTAL, "a1"),
            bridge("brg-susds-v6", SUSDS, SUSDS_PORTAL, "b2"),
            bridge("brg-vault-v6", VAULT, VAULT_PORTAL, "c3"),
            bridge("brg-weth-v6", WETH, WETH_PORTAL, "e5"),
            bridge("brg-ethv-v6", ETH_VAULT, ETH_VAULT_PORTAL, "f6"),
          ],
          features: {
            "fea-swap-v6": {
              project: "swap",
              bridges: { dai: "brg-dai-v6" },
              contracts: { swapEscrowFactory: SKY_FACTORY },
            },
            "fea-sky-v6": {
              project: "sky",
              bridges: { dai: "brg-dai-v6", sUsds: "brg-susds-v6" },
              contracts: {
                skyEscrowFactory: SKY_FACTORY,
                skyWithdrawalExecutor: `0x${"5e".repeat(20)}`,
              },
            },
            "fea-vault-sky-v6": {
              project: "position",
              bridges: sky,
              contracts: {},
              variables: { conversion: "DaiUsds" },
            },
            "fea-vault-morpho-v6": {
              project: "position",
              bridges: { main: "brg-dai-v6", position: "brg-vault-v6" },
              contracts: {},
              variables: { conversion: "DaiUsds" },
            },
            "fea-multistep-v6": { project: "multi_step", bridges: {}, contracts: MULTI_STEP },
            ...extra,
          },
        },
      ],
    },
    { portal: DAI_PORTAL },
  ).deployment

const SKY: HoldingListing = {
  kind: "yield",
  featureId: "fea-vault-sky-v6",
  held: SUSDS,
  portal: SUSDS_PORTAL.toLowerCase(),
  name: "Sky Savings",
  riskText: "Sky risk",
}
const MORPHO: HoldingListing = {
  kind: "yield",
  featureId: "fea-vault-morpho-v6",
  held: VAULT,
  portal: VAULT_PORTAL,
  name: "Morpho",
  curator: "Steakhouse",
  riskText: "Morpho risk",
}
const WETH_SPOT: HoldingListing = {
  kind: "spot",
  featureId: "fea-token-weth-v6",
  held: WETH,
  portal: WETH_PORTAL,
  name: "Ether",
  symbol: "ETH",
  price: { kind: "chainlink", feed: ETH_FEED },
  riskText: "ETH risk",
}
const ETH_YIELD: HoldingListing = {
  kind: "yield",
  featureId: "fea-vault-eth-v6",
  held: ETH_VAULT,
  portal: ETH_VAULT_PORTAL,
  name: "ETH yield",
  riskText: "ETH yield risk",
}
const PINNED = { portal: DAI_PORTAL }

const catalogOf = (listings: HoldingListing[], d = deployment()) =>
  holdingCatalog(d, PINNED, listings)
const nothingHeld = () => false
const yieldsOf = (catalog: HoldingCatalog) => selectHoldings(catalog, nothingHeld, "yield")

describe("holdingCatalog", () => {
  it("shows the listed holdings in profile order, each with its kind, bridges, route and words", () => {
    const { holdings, errors } = yieldsOf(catalogOf([MORPHO, SKY]))

    expect(errors).toEqual([])
    expect(holdings.map((p) => [p.featureId, p.kind, p.exitOnly])).toEqual([
      ["fea-vault-morpho-v6", "yield", false],
      ["fea-vault-sky-v6", "yield", false],
    ])
    expect(holdings[0]).toMatchObject({
      executor: {
        id: "fea-multistep-v6",
        multiStepExecutor: MULTI_STEP.multiStepExecutor,
        adapters: {
          erc4626: MULTI_STEP.erc4626Adapter,
          portalDeposit: MULTI_STEP.portalDepositAdapter,
          skyConverter: MULTI_STEP.skyConverterAdapter,
        },
      },
      base: { portal: DAI_PORTAL },
      held: { portal: VAULT_PORTAL, underlying: VAULT.toLowerCase() },
      terms: "erc4626",
      conversion: "DaiUsds",
      display: { name: MORPHO.name, curator: MORPHO.curator, riskText: MORPHO.riskText },
    })
    expect(holdings[1]).toMatchObject({ held: { portal: SUSDS_PORTAL } })
  })

  it("shows nothing the profile does not list", () => {
    expect(yieldsOf(catalogOf([]))).toEqual({ holdings: [], errors: [] })
    expect(catalogOf([]).all.map((p) => p.featureId)).toEqual([
      "fea-vault-sky-v6",
      "fea-vault-morpho-v6",
      "fea-sky-v6",
    ])
  })

  it("reports a listed holding the manifest lacks, and shows the rest", () => {
    const { holdings, errors } = yieldsOf(
      catalogOf([{ ...MORPHO, featureId: "fea-vault-aave-v6" }, SKY]),
    )

    expect(holdings.map((p) => p.featureId)).toEqual(["fea-vault-sky-v6"])
    expect(errors).toEqual([
      { featureId: "fea-vault-aave-v6", kind: "yield", code: "holding.unlisted" },
    ])
  })

  it("reports why a listed holding's feature is malformed", () => {
    const unknown = "Curve"
    const d = deployment()
    const morpho = d.features!.find((f) => f.id === MORPHO.featureId)!
    const broken = { ...d, features: [{ ...morpho, variables: { conversion: unknown } }] }

    const [error] = catalogOf([MORPHO], broken).errors
    expect(error).toMatchObject({ featureId: MORPHO.featureId, code: "holding.unlisted" })
    expect(error?.detail).toContain(unknown)
  })

  it("lists the Sky escrow as an exit-only holding on its rail, under the engine's on the same shares", () => {
    const ESCROW = { ...SKY, featureId: "fea-sky-v6" }
    const catalog = catalogOf([ESCROW])

    expect(catalog.errors).toEqual([])
    expect(catalog.listed.map((p) => [p.featureId, p.rail, p.exitOnly, p.executor])).toEqual([
      ["fea-sky-v6", "skyEscrow", true, undefined],
    ])
    expect(catalog.listed[0]).toMatchObject({
      kind: "yield",
      terms: "erc4626",
      conversion: "DaiUsds",
      escrow: { factory: SKY_FACTORY },
      held: { portal: SUSDS_PORTAL },
    })
    expect(yieldsOf(catalog).holdings.map((p) => p.featureId)).toEqual(["fea-sky-v6"])
    // The engine's holding on the same zk-sUSDS wins, listed or merely held.
    expect(yieldsOf(catalogOf([ESCROW, SKY])).holdings.map((p) => p.featureId)).toEqual([
      "fea-vault-sky-v6",
    ])
    expect(selectHoldings(catalog, () => true).holdings.map((p) => p.featureId)).toEqual([
      "fea-vault-sky-v6",
      "fea-vault-morpho-v6",
    ])
  })

  it("reports a listed holding of another kind, token or portal than its feature's", () => {
    const { listed, errors } = catalogOf([
      { ...MORPHO, held: SUSDS },
      { ...SKY, portal: VAULT_PORTAL },
      { ...WETH_SPOT, featureId: "fea-vault-morpho-v6", held: VAULT, portal: VAULT_PORTAL },
    ])

    expect(listed).toEqual([])
    expect(errors.map((e) => [e.featureId, e.kind, e.detail?.split(" ")[0]])).toEqual([
      ["fea-vault-morpho-v6", "yield", "held"],
      ["fea-vault-sky-v6", "yield", "portal"],
      ["fea-vault-morpho-v6", "spot", "kind"],
    ])
    expect(errors.every((e) => e.code === "holding.mismatch")).toBe(true)
  })

  it("keeps a holding whose base is neither Main nor a spot holding on Main out", () => {
    const catalog = catalogOf([SKY], deployment({ main: "brg-vault-v6", position: "brg-susds-v6" }))

    expect(catalog.all.map((p) => p.featureId)).toEqual(["fea-vault-morpho-v6", "fea-sky-v6"])
    expect(catalog.errors).toEqual([
      { featureId: "fea-vault-sky-v6", kind: "yield", code: "holding.unlisted" },
    ])
  })

  it("keeps a yield holding whose base is a spot holding, with the base's price", () => {
    const d = deployment(undefined, ETH_FEATURES())
    const catalog = catalogOf([WETH_SPOT, ETH_YIELD], d)

    expect(catalog.errors).toEqual([])
    expect(yieldsOf(catalog).holdings).toMatchObject([
      {
        featureId: "fea-vault-eth-v6",
        base: { portal: WETH_PORTAL },
        held: { portal: ETH_VAULT_PORTAL },
        baseHolding: { featureId: "fea-token-weth-v6", price: WETH_SPOT.price },
      },
    ])
    expect(selectHoldings(catalog, nothingHeld, "spot").holdings).toMatchObject([
      {
        featureId: "fea-token-weth-v6",
        base: { portal: DAI_PORTAL },
        feed: ETH_FEED,
        display: { symbol: "ETH" },
      },
    ])
  })

  it("keeps a holding whose base is a yield holding out", () => {
    const d = deployment(undefined, ETH_FEATURES("brg-vault-v6"))

    expect(catalogOf([], d).all.map((p) => p.featureId)).not.toContain("fea-vault-eth-v6")
  })

  it("marks a holding exit-only where the profile does", () => {
    const { holdings } = yieldsOf(catalogOf([{ ...SKY, exitOnly: true }]))

    expect(holdings.map((p) => p.exitOnly)).toEqual([true])
  })
})

describe("createHoldings", () => {
  const entry = (token: string, atomic: bigint, scope = SCOPE) => ({ scope, token, atomic })
  const setup = (listings: HoldingListing[]) => {
    const balances = memoryStore<BalanceRecords>({ hydrated: true, entries: [] })
    const catalog = memoryStore<HoldingCatalog | undefined>(catalogOf(listings))
    const holdings = createHoldings({
      catalog: catalog.readonly,
      balances: balances.readonly,
      scope: memoryStore<string | null>(SCOPE).readonly,
    })
    return { balances, catalog, holdings: holdings.yield }
  }

  it("keeps a held holding the profile does not list, exit-only and after the listed ones", () => {
    const { balances, holdings } = setup([MORPHO])
    balances.set({
      hydrated: true,
      entries: [entry(SUSDS_L2.toUpperCase().replace("0X", "0x"), 5n)],
    })

    expect(holdings.get()?.holdings.map((p) => [p.featureId, p.exitOnly, p.display])).toEqual([
      ["fea-vault-morpho-v6", false, expect.objectContaining({ name: MORPHO.name })],
      ["fea-vault-sky-v6", true, undefined],
    ])
  })

  it("drops it once the balance is gone, and never counts another account's balance", () => {
    const { balances, holdings } = setup([])
    balances.set({ hydrated: true, entries: [entry(SUSDS_L2, 5n)] })
    const held = holdings.get()

    balances.set({ hydrated: true, entries: [entry(SUSDS_L2, 0n), entry(VAULT_L2, 9n, "other")] })

    expect(held?.holdings.map((p) => p.featureId)).toEqual(["fea-vault-sky-v6"])
    expect(holdings.get()?.holdings).toEqual([])
  })

  it("is unknown until the catalog is read, and keeps its value across an unrelated balance", () => {
    const { balances, catalog, holdings } = setup([SKY])
    const before = holdings.get()
    balances.set({ hydrated: true, entries: [entry(l2("dd"), 1n)] })

    expect(holdings.get()).toBe(before)
    catalog.set(undefined)
    expect(holdings.get()).toBeUndefined()
  })
})
