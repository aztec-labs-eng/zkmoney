import { describe, expect, it } from "vitest"
import { pinnedOxideDeployment } from "@obsidion/core/oxide"
import {
  createPositions,
  memoryStore,
  positionCatalog,
  selectPositions,
  type BalanceRecords,
  type PositionCatalog,
  type PositionListing,
} from "../../src"

const DAI = "0x6B175474E89094C44Da98b954EedeAC495271d0F"
const SUSDS = "0x00000000000000000000000000000000000000d2"
const VAULT = "0x00000000000000000000000000000000000000b1"
const DAI_PORTAL = "0x1E6142c98D83c8D14b09668d90583E940A646458"
const SUSDS_PORTAL = "0x2E6142c98D83c8D14b09668d90583E940A646458"
const VAULT_PORTAL = "0x3E6142c98D83c8D14b09668d90583E940A646458"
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

/** Shaped as oxide's v6 releases: features keyed by id, beside features of other projects. */
const deployment = (
  sky: Record<string, string> = { main: "brg-dai-v6", position: "brg-susds-v6" },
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
          },
        },
      ],
    },
    { portal: DAI_PORTAL },
  ).deployment

const SKY: PositionListing = {
  featureId: "fea-vault-sky-v6",
  vault: SUSDS,
  portal: SUSDS_PORTAL.toLowerCase(),
  name: "Sky Savings",
  riskText: "Sky risk",
}
const MORPHO: PositionListing = {
  featureId: "fea-vault-morpho-v6",
  vault: VAULT,
  portal: VAULT_PORTAL,
  name: "Morpho",
  curator: "Steakhouse",
  riskText: "Morpho risk",
}
const PINNED = { portal: DAI_PORTAL }

const catalogOf = (listings: PositionListing[], d = deployment()) =>
  positionCatalog(d, PINNED, listings)
const nothingHeld = () => false

describe("positionCatalog", () => {
  it("shows the listed positions in profile order, each with its kind, bridges, route and words", () => {
    const { positions, errors } = selectPositions(catalogOf([MORPHO, SKY]), nothingHeld)

    expect(errors).toEqual([])
    expect(positions.map((p) => [p.featureId, p.kind, p.exitOnly])).toEqual([
      ["fea-vault-morpho-v6", "vault", false],
      ["fea-vault-sky-v6", "vault", false],
    ])
    expect(positions[0]).toMatchObject({
      executor: {
        id: "fea-multistep-v6",
        multiStepExecutor: MULTI_STEP.multiStepExecutor,
        adapters: {
          erc4626: MULTI_STEP.erc4626Adapter,
          portalDeposit: MULTI_STEP.portalDepositAdapter,
          skyConverter: MULTI_STEP.skyConverterAdapter,
        },
      },
      main: { portal: DAI_PORTAL },
      position: { portal: VAULT_PORTAL, underlying: VAULT.toLowerCase() },
      conversion: "DaiUsds",
      display: { name: MORPHO.name, curator: MORPHO.curator, riskText: MORPHO.riskText },
    })
    expect(positions[1]).toMatchObject({ position: { portal: SUSDS_PORTAL } })
  })

  it("shows nothing the profile does not list", () => {
    expect(selectPositions(catalogOf([]), nothingHeld)).toEqual({ positions: [], errors: [] })
    expect(catalogOf([]).all.map((p) => p.featureId)).toEqual([
      "fea-vault-sky-v6",
      "fea-vault-morpho-v6",
    ])
  })

  it("reports a listed position the manifest lacks, and shows the rest", () => {
    const { positions, errors } = selectPositions(
      catalogOf([{ ...MORPHO, featureId: "fea-vault-aave-v6" }, SKY]),
      nothingHeld,
    )

    expect(positions.map((p) => p.featureId)).toEqual(["fea-vault-sky-v6"])
    expect(errors).toEqual([{ featureId: "fea-vault-aave-v6", code: "position.unlisted" }])
  })

  it("reports why a listed position's feature is malformed", () => {
    const unknown = "Curve"
    const d = deployment()
    const morpho = d.features!.find((f) => f.id === MORPHO.featureId)!
    const broken = { ...d, features: [{ ...morpho, variables: { conversion: unknown } }] }

    const [error] = catalogOf([MORPHO], broken).errors
    expect(error).toMatchObject({ featureId: MORPHO.featureId, code: "position.unlisted" })
    expect(error?.detail).toContain(unknown)
  })

  it("lists no retired Sky escrow feature", () => {
    const catalog = catalogOf([{ ...SKY, featureId: "fea-sky-v6" }])

    expect(catalog.listed).toEqual([])
    expect(catalog.errors).toEqual([{ featureId: "fea-sky-v6", code: "position.unlisted" }])
  })

  it("reports a listed position bound to another vault or portal than its feature's", () => {
    const { positions, errors } = selectPositions(
      catalogOf([
        { ...MORPHO, vault: SUSDS },
        { ...SKY, portal: VAULT_PORTAL },
      ]),
      nothingHeld,
    )

    expect(positions).toEqual([])
    expect(errors.map((e) => [e.featureId, e.code])).toEqual([
      ["fea-vault-morpho-v6", "position.mismatch"],
      ["fea-vault-sky-v6", "position.mismatch"],
    ])
  })

  it("keeps a position whose Main is another bridge than the pinned one out", () => {
    const catalog = catalogOf([SKY], deployment({ main: "brg-vault-v6", position: "brg-susds-v6" }))

    expect(catalog.all.map((p) => p.featureId)).toEqual(["fea-vault-morpho-v6"])
    expect(catalog.errors).toEqual([{ featureId: "fea-vault-sky-v6", code: "position.unlisted" }])
  })

  it("marks a position exit-only where the profile does", () => {
    const { positions } = selectPositions(catalogOf([{ ...SKY, exitOnly: true }]), nothingHeld)

    expect(positions.map((p) => p.exitOnly)).toEqual([true])
  })
})

describe("createPositions", () => {
  const entry = (token: string, atomic: bigint, scope = SCOPE) => ({ scope, token, atomic })
  const setup = (listings: PositionListing[]) => {
    const balances = memoryStore<BalanceRecords>({ hydrated: true, entries: [] })
    const catalog = memoryStore<PositionCatalog | undefined>(catalogOf(listings))
    const positions = createPositions({
      catalog: catalog.readonly,
      balances: balances.readonly,
      scope: memoryStore<string | null>(SCOPE).readonly,
    })
    return { balances, catalog, positions }
  }

  it("keeps a held position the profile does not list, exit-only and after the listed ones", () => {
    const { balances, positions } = setup([MORPHO])
    balances.set({
      hydrated: true,
      entries: [entry(SUSDS_L2.toUpperCase().replace("0X", "0x"), 5n)],
    })

    expect(positions.get()?.positions.map((p) => [p.featureId, p.exitOnly, p.display])).toEqual([
      ["fea-vault-morpho-v6", false, expect.objectContaining({ name: MORPHO.name })],
      ["fea-vault-sky-v6", true, undefined],
    ])
  })

  it("drops it once the balance is gone, and never counts another account's balance", () => {
    const { balances, positions } = setup([])
    balances.set({ hydrated: true, entries: [entry(SUSDS_L2, 5n)] })
    const held = positions.get()

    balances.set({ hydrated: true, entries: [entry(SUSDS_L2, 0n), entry(VAULT_L2, 9n, "other")] })

    expect(held?.positions.map((p) => p.featureId)).toEqual(["fea-vault-sky-v6"])
    expect(positions.get()?.positions).toEqual([])
  })

  it("is unknown until the catalog is read, and keeps its value across an unrelated balance", () => {
    const { balances, catalog, positions } = setup([SKY])
    const before = positions.get()
    balances.set({ hydrated: true, entries: [entry(l2("dd"), 1n)] })

    expect(positions.get()).toBe(before)
    catalog.set(undefined)
    expect(positions.get()).toBeUndefined()
  })
})
