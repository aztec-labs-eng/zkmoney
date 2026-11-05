import { describe, expect, it, vi } from "vitest"
import { memoryBackend } from "../../../src/engine/memoryBackend"
import { startRuntime } from "../../../src/engine/runtime"
import { openPositions } from "../../../src/core/services/positions/openPositions"
import type { PositionsService } from "../../../src/core/services/positions/openPositions"
import { settlePositionMoves } from "../../../src/core/services/positions/settlePositionMoves"
import { waitForMoveState } from "../../../src/core/services/positions/waitForMoveState"
import { later, periodicSteps, sessions, table } from "../../engine/taskTable"
import { DAI, DEPLOYMENT, deposited, harness, LISTINGS, VAULT } from "./fixtures"
import { WETH_DEPLOYMENT, WETH_LISTING } from "./fixtures"
import type { Harness } from "./fixtures"

function open(
  h: Harness,
  wallet = later<unknown>("wallet").resource,
  listings = LISTINGS,
  deployment = DEPLOYMENT,
): PositionsService {
  const { conversions, routes, account, db, moves, withdrawals, node, operationId, wake, now } =
    h.deps
  return openPositions({
    conversions,
    routes,
    account,
    db,
    moves,
    withdrawals,
    node,
    operationId,
    wake,
    now,
    wallet,
    listings,
    deployment,
    pinned: { portal: DEPLOYMENT.bridges[0]!.portal },
  })
}

describe("openPositions", () => {
  it("lists the profile's positions, ready where a conversion reaches the vault", () => {
    const listed = open(harness()).list()
    expect(listed.map((p) => [p.featureId, p.kind, p.name, p.conversion, p.availability])).toEqual([
      ["fea-vault-mock", "vault", "fea-vault-mock", "None", "ready"],
      ["fea-vault-psm", "vault", "fea-vault-psm", "Psm", "noRoute"],
      ["fea-vault-absent", undefined, undefined, undefined, "unlisted"],
      ["fea-vault-mock", undefined, undefined, undefined, "mismatch"],
    ])
  })

  it("reads both bridges and prices the shares on the vault", async () => {
    expect(await open(harness()).balance("fea-vault-mock")).toEqual({
      featureId: "fea-vault-mock",
      kind: "vault",
      token: VAULT,
      asset: DAI,
      amount: 40n,
      value: 80n,
      main: 500n,
    })
  })

  it("quotes with the tips on top through its routes", async () => {
    const h = harness()
    const quote = vi.spyOn(h.deps.routes, "quote")
    await open(h).quote("fea-vault-mock", "in", 100n, { tipsOnTop: true })
    expect(quote).toHaveBeenCalledWith(expect.anything(), "in", 100n, { tipsOnTop: true })
  })

  it("sends a token position to an L1 address, tracked by its withdrawal alone", async () => {
    const h = harness()
    const to = { recipient: "0x00000000000000000000000000000000000005a1" as const, native: true }
    const positions = open(h, undefined, [...LISTINGS, WETH_LISTING], WETH_DEPLOYMENT)
    await expect(positions.send("fea-vault-mock", 10n, to)).rejects.toMatchObject({
      code: "position.noRoute",
    })
    await expect(positions.send("fea-token-weth", 10n, to)).rejects.toMatchObject({
      code: "position.notNative",
    })
    vi.spyOn(h.deps.routes, "wrapsNative").mockResolvedValue(true)
    const record = await positions.send("fea-token-weth", 10n, to)
    expect(record).toMatchObject({ recipient: to.recipient, amount: "10", tokenSymbol: "DAI" })
    expect(h.deps.moves.list.get().records).toEqual([])
  })

  it("refuses to recover a move it does not hold, and names what recovery needs", async () => {
    const h = harness()
    const positions = open(h)
    const { id } = await positions.add("fea-vault-mock", 100n)
    const to = "0x00000000000000000000000000000000000000ab"
    await expect(positions.recover("fea-vault-mock", "nope", to)).rejects.toMatchObject({
      code: "position.moveUnknown",
    })
    await expect(positions.recover("fea-vault-mock", id, to)).rejects.toMatchObject({
      code: "position.recoveryUnavailable",
    })
  })
})

describe("waitForMoveState", () => {
  it("resolves once the move reads the state, from the stores alone", async () => {
    const h = harness()
    const positions = open(h)
    const { id } = await positions.add("fea-vault-mock", 100n)
    const done = waitForMoveState(positions, id, "done", { ms: 5_000 })

    await h.deps.withdrawals.apply(id, { type: "patch", fields: { phase: "done" } })
    h.l1.deposit = deposited()
    await settlePositionMoves(h.deps)
    expect(await done).toEqual({ kind: "done" })
  })

  it("ends on its timeout", async () => {
    const h = harness()
    const positions = open(h)
    const { id } = await positions.add("fea-vault-mock", 100n)
    await expect(waitForMoveState(positions, id, "done", { ms: 10 })).rejects.toMatchObject({
      code: "timeout",
    })
  })
})

describe("positionsSettle", () => {
  it("settles every 10 s while visible and the wallet is ready", async () => {
    vi.useFakeTimers()
    const h = harness(memoryBackend())
    const wallet = later<unknown>("wallet")
    const positions = open(h, wallet.resource)
    const passes = vi.fn()
    const moves = h.deps.moves
    const open_ = moves.open
    moves.open = async () => {
      passes()
      return open_()
    }
    const s = sessions(startRuntime)
    // The replay's one pass settles too; this counts the cadence alone.
    s.tasks.push(...positions.tasks.filter((t) => t.name === "positionsSettle"))
    try {
      await table(
        periodicSteps(s, () => wallet.ready("w"), 10_000),
        () => passes.mock.calls.length,
      )
    } finally {
      s.end()
      vi.useRealTimers()
    }
  })
})
