// @vitest-environment node
import {
  deploymentHoldings,
  holdingCatalog,
  pinnedOxideDeployment,
  type DeploymentHoldings,
} from "@obsidion/core/oxide"
import {
  boundRails,
  derived,
  memoryStore,
  service,
  vaultSwapTargets,
  type BalanceEntry,
  type BoundRail,
  type MoveRecord,
  type MovesAccount,
  type RecordSet,
} from "@obsidion/front-core/headless"
import { describe, expect, it } from "vitest"
import staging from "../../../../front-core/test/fixtures/oxideReleases.v6-staging.json"
import { liveMoveRails, moveRails } from "../../../src/flows/savings/movesSession"

type Routes = Parameters<typeof moveRails>[2]

const SKY = "fea-sky-v6b"
const VAULT = "fea-vault-psm-v6b"

/** Ports that count how many executor ports were built. */
const countingRoutes = () => {
  const built = { executorPorts: 0 }
  const routes: Routes = () => {
    built.executorPorts += 1
    return {} as ReturnType<Routes>
  }
  return { routes, built }
}

/** Each bound rail's holdings, and the ones that take a move in. */
const shown = (rails: readonly BoundRail[]) =>
  rails.map((rail: BoundRail) =>
    rail((r) => ({
      holdings: r.holdings.map((h) => h.id),
      listed: r.holdings.filter((h) => r.listed.has(h.id)).map((h) => h.id),
    })),
  )

/**
 * Staging's second deployment with the Sky converter adapter on its executor and a `Psm` vault on a
 * bridge of its own. The profile names Sky, and the vault too when `named`, in place of the
 * manifest's feature.
 */
function withVaults(named = false): DeploymentHoldings {
  const entry = staging.deployments[1]!
  const multistep = entry.features["fea-multistep-v6c"]!
  const adapter = { skyConverterAdapter: "0x0000000000000000000000000000000000000ad3" }
  const vault = {
    project: "position",
    bridges: { main: "brg-tst-v6b", position: "brg-shr-v6b" },
    contracts: {},
    variables: { conversion: "Psm" },
  }
  const features = {
    ...entry.features,
    ...(named ? {} : { [VAULT]: vault }),
    "fea-multistep-v6c": { ...multistep, contracts: { ...multistep.contracts, ...adapter } },
  }
  const [susds, tst] = [entry.bridges[0]!, entry.bridges[1]!]
  const [token, portal] = [
    "0x00000000000000000000000000000000000005a1",
    "0x00000000000000000000000000000000000005a2",
  ]
  const shares = {
    ...tst,
    key: "shr",
    bridgeId: "brg-shr-v6b",
    token,
    underlying: token,
    portal,
    l2Token: `0x${"5a".repeat(32)}`,
    l2TokenImmutables: { ...tst.l2TokenImmutables, portal },
  }
  const manifest = {
    ...staging,
    deployments: [
      staging.deployments[0],
      { ...entry, bridges: [...entry.bridges, shares], features },
    ],
  }
  const { deployment } = pinnedOxideDeployment(manifest, { portal: tst.portal })
  return deploymentHoldings(deployment, [
    { id: SKY, portal: susds.portal, base: tst.portal, conversion: "DaiUsds" },
    ...(named ? [{ id: "psm", portal, base: tst.portal, conversion: "Psm" }] : []),
  ])
}

describe("moveRails", () => {
  it.each([
    ["Sky alone listed", [SKY]],
    ["the vault alone listed", [VAULT]],
    ["both listed", [VAULT, SKY]],
  ])("binds one rail over every holding, and only a listed one takes a move in: %s", (_, ids) => {
    const deployment = withVaults()
    const { routes, built } = countingRoutes()
    const { holdings } = holdingCatalog(deployment, ids)
    expect(shown(moveRails(deployment.holdings, holdings, routes, false))).toEqual([
      { holdings: [VAULT, SKY], listed: ids },
    ])
    expect(built.executorPorts).toBe(1)
  })

  it("offers Sky and a vault as each other's swap targets, whether the manifest or the profile names the vault", () => {
    for (const [named, vault] of [
      [false, VAULT],
      [true, "psm"],
    ] as const) {
      const deployment = withVaults(named)
      const { holdings } = holdingCatalog(deployment, [SKY, vault])
      const { routes } = countingRoutes()
      const targets = vaultSwapTargets(moveRails(deployment.holdings, holdings, routes, false))
      expect(targets.get(SKY)).toEqual([vault])
      expect(targets.get(vault)).toEqual([SKY])
    }
  })
})

const SCOPE = "sandbox:0xacc"
const loaded = <T>(records: T[]): RecordSet<T> => ({ records, loaded: true, failed: false })

describe("liveMoveRails", () => {
  const deployment = withVaults()
  const shareToken = deployment.holdings.find((h) => h.id === VAULT)!.l2Token
  const move = (phase: MoveRecord["phase"]) =>
    ({ id: "m1", holdingId: VAULT, direction: "in", phase } as MoveRecord)

  /** The profile lists no holding; the account's moves and share balances are stores. */
  const live = (moves: MoveRecord[], shares: bigint, { holdings } = deployment) => {
    const { routes, built } = countingRoutes()
    const movesStore = memoryStore(loaded(moves))
    const entry: BalanceEntry = {
      scope: SCOPE,
      token: shareToken,
      atomic: shares,
      updatedAt: 1,
    } as BalanceEntry
    const balances = memoryStore(loaded([entry]))
    const sighted = memoryStore(false)
    const rails = liveMoveRails(holdings, [], routes, {
      moves: movesStore.readonly,
      balances: balances.readonly,
      sighted: sighted.readonly,
      scope: SCOPE,
    })
    return { rails, built, movesStore, balances, sighted }
  }

  // An unlisted holding's funds can leave, and a move in is refused (`move.exitOnly`).
  const EXIT_ONLY = [{ holdings: [VAULT, SKY], listed: [] }]

  it("binds an unlisted vault's rail, exit-only, while the account has an unfinished move", () => {
    const { rails, built, movesStore } = live([move("burned")], 0n)
    expect(shown(rails.get())).toEqual(EXIT_ONLY)
    expect(built.executorPorts).toBe(1)
    movesStore.set(loaded([move("claimed")]))
    expect(rails.get()).toEqual([])
  })

  it("binds an unlisted vault's rail, exit-only, while the account holds its shares", () => {
    const { rails, built } = live([], 5n)
    expect(shown(rails.get())).toEqual(EXIT_ONLY)
    expect(built.executorPorts).toBe(1)
  })

  it("binds an unlisted vault's rail, exit-only, once the rescan sights a burn the moves engine may own", () => {
    const { rails, built, sighted } = live([], 0n)
    expect(rails.get()).toEqual([])
    sighted.set(true)
    expect(shown(rails.get())).toEqual(EXIT_ONLY)
    expect(built.executorPorts).toBe(1)
  })

  it("binds no rail for a sighting on a deployment with no vault", () => {
    const { rails, built, sighted } = live([], 0n, { holdings: [], rejected: [] })
    sighted.set(true)
    expect(rails.get()).toEqual([])
    expect(built.executorPorts).toBe(0)
  })

  it("binds no rail and builds no executor port for an account with neither", () => {
    const { rails, built, balances } = live([move("claimed")], 0n)
    expect(rails.get()).toEqual([])
    // Shares on another account's scope are not this account's.
    const other = { scope: "sandbox:0xother", token: shareToken, atomic: 5n, updatedAt: 1 }
    balances.set(loaded([other as BalanceEntry]))
    expect(rails.get()).toEqual([])
    expect(built.executorPorts).toBe(0)
  })

  it("keeps the same rails, and one executor port, while what it binds is unchanged", () => {
    const { rails, built, movesStore } = live([move("burned")], 5n)
    const first = rails.get()
    movesStore.set(loaded([move("depositSeen")]))
    expect(rails.get()).toBe(first)
    movesStore.set(loaded([]))
    expect(rails.get()).toBe(first)
    expect(built.executorPorts).toBe(1)
  })

  it("reaches a reader of the bound rails once shares arrive after the ports are built", async () => {
    const { rails, balances } = live([], 0n)
    const ports = service("movePorts", { from: [], retry: "manual" }, async () => ({
      rails,
      account: {} as MovesAccount,
    }))
    await ports.ready()
    const bound = derived([boundRails(ports)], (rails) => rails.length > 0)
    const seen: boolean[] = []
    bound.subscribe(() => seen.push(bound.get()))
    expect(bound.get()).toBe(false)
    const entry = { scope: SCOPE, token: shareToken, atomic: 5n, updatedAt: 1 } as BalanceEntry
    balances.set(loaded([entry]))
    expect(bound.get()).toBe(true)
    await Promise.resolve()
    expect(seen).toEqual([true])
  })
})
