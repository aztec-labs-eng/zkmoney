import { describe, expect, it, vi } from "vitest"
import { holdingCatalog } from "../../../src/engine/holdings"
import { memoryBackend } from "../../../src/engine/memoryBackend"
import { startRuntime } from "../../../src/engine/runtime"
import { movesServiceTasks, openMoves } from "../../../src/core/services/moves/openMoves"
import type { MovesService } from "../../../src/core/services/moves/openMoves"
import { settleMoves } from "../../../src/core/services/moves/settleMoves"
import { waitForMoveState } from "../../../src/core/services/moves/waitForMoveState"
import { later, periodicSteps, sessions, table } from "../../engine/taskTable"
import { DAI, DAI_PORTAL, DEPLOYMENT, deposited, harness, LISTINGS, VAULT } from "./fixtures"
import { EXECUTOR, RECOVERY_TX, SKY_DEPLOYMENT, SKY_ESCROW_LISTING, SKY_FACTORY } from "./fixtures"
import { SKY_LISTING } from "./fixtures"
import { selectMoveState } from "../../../src/engine/moveState"

/** What `SKY_DEPLOYMENT` lists after the Sky holding: its other holdings, exit-only. */
const LIST_REST = ["fea-vault-mock", "fea-vault-psm"]
import { ETH_YIELD_DEPLOYMENT, ETH_YIELD_LISTING, WETH_DEPLOYMENT, WETH_LISTING } from "./fixtures"
import { WETH_PORTAL } from "./fixtures"
import type { Harness } from "./fixtures"

function open(h: Harness, listings = LISTINGS, deployment = DEPLOYMENT): MovesService {
  const { adapters, routesFor, account, db, moves, withdrawals, node, operationId, wake, now } =
    h.deps
  return openMoves({
    adapters,
    routesFor,
    account,
    db,
    moves,
    withdrawals,
    node,
    operationId,
    wake,
    now,
    catalog: holdingCatalog(deployment, { portal: DEPLOYMENT.bridges[0]!.portal }, listings),
  })
}

describe("openMoves", () => {
  it("lists the profile's holdings, ready where a conversion and terms reach the held token", () => {
    const listed = open(harness()).list()
    expect(listed.map((p) => [p.featureId, p.kind, p.name, p.conversion, p.availability])).toEqual([
      ["fea-vault-mock", "yield", "fea-vault-mock", "None", "ready"],
      ["fea-vault-psm", "yield", "fea-vault-psm", "Psm", "noRoute"],
      ["fea-vault-absent", "yield", undefined, undefined, "unlisted"],
      ["fea-vault-mock", "yield", undefined, undefined, "mismatch"],
    ])
  })

  it("reads both bridges and prices the shares through the terms", async () => {
    expect(await open(harness()).balance("fea-vault-mock")).toEqual({
      featureId: "fea-vault-mock",
      kind: "yield",
      token: VAULT,
      asset: DAI,
      amount: 40n,
      value: 80n,
      base: 500n,
    })
  })

  it("moves a yield holding in from its spot base, not Main", async () => {
    const h = harness()
    h.account.balances.set(WETH_PORTAL, 50n)
    const moves = open(h, [WETH_LISTING, ETH_YIELD_LISTING], ETH_YIELD_DEPLOYMENT)
    expect(
      moves
        .list()
        .slice(0, 2)
        .map((p) => [p.featureId, p.kind, p.availability]),
    ).toEqual([
      ["fea-token-weth", "spot", "ready"],
      ["fea-vault-eth", "yield", "ready"],
    ])
    await moves.add("fea-vault-eth", 10n)
    expect(h.account.burned).toEqual([[WETH_PORTAL, "in", EXECUTOR]])
    expect(h.account.balances.get(WETH_PORTAL)).toBe(40n)
    expect(h.account.balances.get(DAI_PORTAL)).toBe(500n)
  })

  it("quotes with the tips on top through its routes", async () => {
    const h = harness()
    const quote = vi.spyOn(h.routes, "quote")
    await open(h).quote("fea-vault-mock", "in", 100n, { tipsOnTop: true })
    expect(quote).toHaveBeenCalledWith(expect.anything(), "in", 100n, { tipsOnTop: true })
  })

  it("sends a spot holding to an L1 address, tracked by its withdrawal alone", async () => {
    const h = harness()
    const order = {
      amount: 10n,
      recipient: "0x00000000000000000000000000000000000005a1" as const,
      native: true,
    }
    const service = open(h, [...LISTINGS, WETH_LISTING], WETH_DEPLOYMENT)
    await expect(service.send("fea-vault-mock", order)).rejects.toMatchObject({
      code: "holding.noRoute",
    })
    await expect(service.send("fea-token-weth", order)).rejects.toMatchObject({
      code: "holding.notNative",
    })
    vi.spyOn(h.routes, "wrapsNative").mockResolvedValue(true)
    const record = await service.send("fea-token-weth", order)
    expect(record).toMatchObject({ recipient: order.recipient, amount: "10", tokenSymbol: "DAI" })
    expect(h.deps.moves.list.get().records).toEqual([])
  })
})

describe("openMoves: recovery", () => {
  const sky = () =>
    holdingCatalog(SKY_DEPLOYMENT, { portal: DAI_PORTAL }, [SKY_ESCROW_LISTING, SKY_LISTING])

  it("recovers an escrow move the relayer dropped, to the address given", async () => {
    const h = harness(undefined, undefined, sky())
    const service = open(h, [SKY_ESCROW_LISTING, SKY_LISTING], SKY_DEPLOYMENT)
    const move = await service.withdraw("fea-sky-sandbox", 30n)
    expect(service.recoverable(move)).toBe(true)
    await h.deps.withdrawals.apply(move.id, { type: "patch", fields: { phase: "done" } })

    const to = `0x${"7a".repeat(20)}` as const
    expect(await service.recover("fea-sky-sandbox", move.id, to)).toBe(RECOVERY_TX)
    expect(h.l1.recoveries).toEqual([{ id: move.id, to, account: h.account.recoveryAccount }])
    expect(h.account.recovered).toEqual([{ to: SKY_FACTORY, data: `0x${"ff".repeat(4)}` }])
    const recovered = (await h.deps.moves.get(move.id))!
    expect(recovered).toMatchObject({ phase: "recovered", recoveredTo: to })
    expect(selectMoveState(recovered, undefined, 0)).toEqual({ kind: "recovered" })
    await expect(service.recover("fea-sky-sandbox", move.id, to)).rejects.toMatchObject({
      code: "move.noRecovery",
    })
  })

  it("has no recovery for an executor move, or on a front that cannot sign", async () => {
    const h = harness(undefined, undefined, sky())
    const service = open(h, [SKY_ESCROW_LISTING, SKY_LISTING], SKY_DEPLOYMENT)
    const move = await service.add("fea-vault-sky", 100n)
    expect(service.recoverable(move)).toBe(false)
    expect(service.recoverable({ rail: undefined })).toBe(false)
    await expect(
      service.recover("fea-vault-sky", move.id, `0x${"7a".repeat(20)}`),
    ).rejects.toMatchObject({ code: "move.noRecovery" })

    delete h.account.recovery
    expect(service.recoverable({ rail: "skyEscrow" })).toBe(false)
  })

  it("lists one line per token: the engine's holding over the escrow's, which it still serves", async () => {
    const h = harness(undefined, undefined, sky())
    const service = open(h, [SKY_ESCROW_LISTING, SKY_LISTING], SKY_DEPLOYMENT)
    expect(service.list().map((p) => p.featureId)).toEqual(["fea-vault-sky", ...LIST_REST])
    expect((await service.balance("fea-sky-sandbox")).amount).toBe(30n)
  })
})

describe("waitForMoveState", () => {
  it("resolves once the move reads the state, from the stores alone", async () => {
    const h = harness()
    const service = open(h)
    const { id } = await service.add("fea-vault-mock", 100n)
    const done = waitForMoveState(service, id, "done", { ms: 5_000 })

    await h.deps.withdrawals.apply(id, { type: "patch", fields: { phase: "done" } })
    h.l1.deposit = deposited()
    await settleMoves(h.deps)
    expect(await done).toEqual({ kind: "done" })
  })

  it("ends on its timeout", async () => {
    const h = harness()
    const service = open(h)
    const { id } = await service.add("fea-vault-mock", 100n)
    await expect(waitForMoveState(service, id, "done", { ms: 10 })).rejects.toMatchObject({
      code: "timeout",
    })
  })
})

describe("movesSettle", () => {
  it("settles every 10 s while visible and the service is built", async () => {
    vi.useFakeTimers()
    const h = harness(memoryBackend())
    const service = later<MovesService>("moves")
    const passes = vi.fn()
    const moves = h.deps.moves
    const open_ = moves.open
    moves.open = async () => {
      passes()
      return open_()
    }
    const s = sessions(startRuntime)
    // The replay's one pass settles too; this counts the cadence alone.
    s.tasks.push(...movesServiceTasks(service.resource).filter((t) => t.name === "movesSettle"))
    try {
      await table(
        periodicSteps(s, () => service.ready(open(h)), 10_000),
        () => passes.mock.calls.length,
      )
    } finally {
      s.end()
      vi.useRealTimers()
    }
  })
})
