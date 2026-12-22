// @vitest-environment node
import { describe, expect, it } from "vitest"
import {
  deploymentHoldings,
  pinnedOxideDeployment,
  type Holding,
  type OxideBridge,
} from "@obsidion/core/oxide"
import type { OxideEnvTuple } from "@obsidion/core/types"
import type { BalanceEntry } from "../../../src/engine/balances/balances"
import {
  retiredMovesHolding,
  savingsHolding,
  savingsHoldings,
  selectHoldings,
} from "../../../src/engine/balances/holdings"
import type { RecordSet } from "../../../src/engine/store/persistentStore"
import staging from "../../fixtures/oxideReleases.v6-staging.json"

const SCOPE = "sandbox:0xaccount"

const bridge = (l2Token: string, underlying = `0x${l2Token.slice(2, 4).repeat(20)}`) =>
  ({
    underlying,
    token: underlying,
    portal: underlying,
    l2Token,
    tuple: {} as OxideEnvTuple,
  } as OxideBridge)

const holding = (
  id: string,
  l2Token: string,
  conversion: Holding["conversion"] = "None",
): Holding => ({
  id,
  kind: "yield",
  l2Token,
  base: bridge("0xda"),
  held: bridge(l2Token),
  terms: "erc4626",
  conversion,
  executor: { id: "fea-multistep-v6", address: "0xe0", adapters: {} },
})

const balances = (...held: [token: string, atomic: bigint, scope?: string][]) =>
  ({
    records: held.map(([token, atomic, scope = SCOPE]) => ({ scope, token, atomic })),
    loaded: true,
    failed: false,
  } satisfies RecordSet<BalanceEntry>)

const SKY = holding("fea-sky-v6", "0x5a", "DaiUsds")
const SKY_OLD = holding("fea-sky-v5", "0x5a", "DaiUsds")
const VAULT = holding("fea-vault-v6", "0x7b")
const SPARK = holding("fea-spark-v6", "0x9c")

const lines = (catalog: Holding[], deployment: Holding[], held: RecordSet<BalanceEntry>) =>
  selectHoldings({ holdings: catalog }, { holdings: deployment, rejected: [] }, held, SCOPE).map(
    ({ id, exitOnly, holdingIds }) => ({ id, exitOnly, holdingIds }),
  )

describe("selectHoldings", () => {
  it("shows every listed holding in profile order, held or not", () => {
    expect(lines([VAULT, SKY], [SKY, VAULT], balances([SKY.l2Token, 5n]))).toEqual([
      { id: VAULT.id, exitOnly: false, holdingIds: [VAULT.id] },
      { id: SKY.id, exitOnly: false, holdingIds: [SKY.id] },
    ])
  })

  it("shows a delisted holding the account holds as exit-only, after the listed ones", () => {
    const held = balances([VAULT.l2Token.toUpperCase(), 1n], [SPARK.l2Token, 0n])
    expect(lines([SKY], [VAULT, SKY, SPARK], held)).toEqual([
      { id: SKY.id, exitOnly: false, holdingIds: [SKY.id] },
      { id: VAULT.id, exitOnly: true, holdingIds: [VAULT.id] },
    ])
  })

  it("hides a delisted holding with no shares, or with shares only in another account", () => {
    expect(lines([SKY], [SKY, VAULT], balances([VAULT.l2Token, 0n]))).toHaveLength(1)
    expect(lines([SKY], [SKY, VAULT], balances([VAULT.l2Token, 9n, "other"]))).toHaveLength(1)
    expect(lines([], [SKY, VAULT], { records: [], loaded: false, failed: false })).toEqual([])
  })

  it("keeps one line for two holdings on one token, naming both as its moves' holdings", () => {
    const held = balances([SKY.l2Token, 3n])
    expect(lines([SKY], [SKY_OLD, SKY], held)).toEqual([
      { id: SKY.id, exitOnly: false, holdingIds: [SKY_OLD.id, SKY.id] },
    ])
    expect(lines([], [SKY_OLD, SKY], held)).toEqual([
      { id: SKY_OLD.id, exitOnly: true, holdingIds: [SKY_OLD.id, SKY.id] },
    ])
  })
})

describe("savingsHoldings", () => {
  const priced = (listed: string[] | undefined, deployment: Holding[]) =>
    savingsHoldings({ holdings: deployment, rejected: [] }, listed).map((h) => h.id)

  it("prices each holding, the listed first, one per share token", () => {
    expect(priced([VAULT.id], [SKY_OLD, SKY, VAULT])).toEqual([VAULT.id, SKY_OLD.id])
    expect(priced([SKY.id, VAULT.id], [SKY_OLD, VAULT, SKY])).toEqual([SKY.id, VAULT.id])
    expect(priced(undefined, [SKY_OLD, SKY, VAULT])).toEqual([SKY_OLD.id, VAULT.id])
  })

  it("gives a reader of one holding the first priced", () => {
    const pick = (listed: string[] | undefined, deployment: Holding[]) =>
      savingsHolding({ holdings: deployment, rejected: [] }, listed)?.id
    expect(pick([VAULT.id, SKY.id], [SKY, VAULT])).toBe(VAULT.id)
    expect(pick([SKY.id, SKY_OLD.id], [SKY_OLD, SKY])).toBe(SKY.id)
    expect(pick(undefined, [])).toBeUndefined()
  })

  it("counts a retired rollup's moves in the first Sky holding, past a vault", () => {
    const counted = (listed: string[], deployment: Holding[]) =>
      retiredMovesHolding({ holdings: deployment, rejected: [] }, listed)?.id
    expect(counted([VAULT.id, SKY.id], [SKY, VAULT])).toBe(SKY.id)
    expect(counted([VAULT.id], [VAULT])).toBeUndefined()
  })
})

describe("the committed staging manifest", () => {
  it("reads a vault on dep-v6b through its fea-multistep-v6c executor", () => {
    const entry = staging.deployments[1]!
    const executor = entry.features["fea-multistep-v6c"]!
    const vault = (conversion: string) => ({
      project: "position",
      bridges: { main: "brg-tst-v6b", position: "brg-susds-v6b" },
      contracts: {},
      variables: { conversion },
    })
    const withVaults = {
      ...staging,
      deployments: [
        staging.deployments[0],
        {
          ...entry,
          features: {
            ...entry.features,
            "fea-vault-psm-v6b": vault("Psm"),
            "fea-vault-susds-v6b": vault("DaiUsds"),
          },
        },
      ],
    }
    const { deployment } = pinnedOxideDeployment(withVaults, { portal: entry.bridges[1]!.portal })
    const { holdings, rejected } = deploymentHoldings(deployment)

    expect(holdings.map((h) => h.id)).toEqual(["fea-vault-psm-v6b"])
    expect(holdings[0]?.executor).toEqual({
      id: "fea-multistep-v6c",
      address: executor.contracts.multiStepExecutor,
      adapters: {
        across: executor.contracts.acrossAdapter,
        cctp: executor.contracts.cctpAdapter,
        curve: executor.contracts.curveAdapter,
        erc4626: executor.contracts.erc4626Adapter,
        lifiIntent: executor.contracts.lifiIntentAdapter,
        makerPsm: executor.contracts.makerPsmAdapter,
        portalDeposit: executor.contracts.portalDepositAdapter,
        uniswapV3: executor.contracts.uniswapV3Adapter,
        weth: executor.contracts.wethAdapter,
      },
    })
    // Staging's executor has no Sky converter, so a DAI-to-USDS vault cannot run there.
    const missing = ["fea-multistep-v6c", "skyConverterAdapter"].join(" ")
    expect(rejected).toEqual([
      {
        id: "fea-vault-susds-v6b",
        code: "holding.unusableAddress",
        detail: missing,
      },
    ])
  })
})
