import { describe, expect, it } from "vitest"
import { selectPositionMoveState } from "../../../src/engine/positionMoveState"
import type { PositionMoveRecord } from "../../../src/engine/positionMoveTransition"
import type { WithdrawalPatch } from "../../../src/engine/withdrawalTransition"
import {
  buildPositionMove,
  runPositionMove,
} from "../../../src/core/services/positions/positionMoveFlows"
import { settlePositionMoves } from "../../../src/core/services/positions/settlePositionMoves"
import { DAI_PORTAL, deposited, harness, RELEASE_TX, VAULT_PORTAL } from "./fixtures"
import type { Harness } from "./fixtures"

async function move(h: Harness, direction: "in" | "out", amount: bigint) {
  return runPositionMove(
    h.deps,
    await buildPositionMove(h.deps, "fea-vault-mock", direction, amount),
  )
}

/** The tracker's part: the burn's withdrawal at `fields.phase`. */
const track = (h: Harness, id: string, fields: Omit<WithdrawalPatch, "reorgEpoch">) =>
  h.deps.withdrawals.apply(id, { type: "patch", fields })

async function stateOf(h: Harness, id: string, now = 1_000) {
  const move = (await h.deps.moves.get(id))!
  const withdrawal = (await h.deps.withdrawals.get(id))!
  return { move, state: selectPositionMoveState(move, withdrawal, now) }
}

describe("runPositionMove", () => {
  it("seeds the move with its burn's withdrawal and resolves once the burn is on L2", async () => {
    const h = harness()
    const record = await move(h, "in", 100n)

    expect(record).toMatchObject({
      featureId: "fea-vault-mock",
      direction: "in",
      amount: 100n,
      phase: "burning",
      route: { steps: ["erc4626Deposit", "portalDeposit"], payloadBytes: 3 },
      scanFrom: 7n,
    })
    expect(await h.deps.withdrawals.get(record.id)).toMatchObject({
      phase: "l2_mined",
      deployment: { portal: DAI_PORTAL },
    })
    expect((await stateOf(h, record.id)).state).toEqual({ kind: "pending" })
    expect(h.account.balances.get(DAI_PORTAL)).toBe(400n)
  })

  it("fails the burn's withdrawal when the burn throws, and the pass fails the move", async () => {
    const h = harness()
    h.account.burnFails = new Error("proof failed")
    const plan = await buildPositionMove(h.deps, "fea-vault-mock", "in", 100n)
    await expect(runPositionMove(h.deps, plan)).rejects.toBe(h.account.burnFails)

    const [record] = h.deps.moves.list.get().records
    expect((await stateOf(h, record!.id)).state.kind).toBe("failed")
    await settlePositionMoves(h.deps)
    expect((await h.deps.moves.get(record!.id))?.phase).toBe("failed")
  })

  it("names why a position cannot move", async () => {
    const h = harness()
    await expect(buildPositionMove(h.deps, "nope", "in", 1n)).rejects.toMatchObject({
      code: "position.unknown",
    })
    await expect(buildPositionMove(h.deps, "fea-vault-psm", "in", 1n)).rejects.toMatchObject({
      code: "position.noRoute",
    })
  })
})

describe("settlePositionMoves", () => {
  it("stores the vault's limits while the release waits, which reads as delayed", async () => {
    const h = harness()
    const { id } = await move(h, "out", 40n)
    await track(h, id, { phase: "finalizing_l1" })
    h.l1.limits = { ...h.l1.limits, maxRedeem: 0n }

    await settlePositionMoves(h.deps)
    const { move: record, state } = await stateOf(h, id)
    expect(record).toMatchObject({ phase: "burned", observed: { vault: { maxRedeem: 0n } } })
    expect(state).toEqual({ kind: "delayed", reason: "illiquidVault", dropped: false })

    h.l1.limits = { ...h.l1.limits, maxRedeem: 100n }
    await settlePositionMoves(h.deps)
    expect((await stateOf(h, id)).state).toEqual({ kind: "pending" })
  })

  it("carries a released move through its deposit and claim in one pass", async () => {
    const h = harness()
    const { id } = await move(h, "out", 40n)
    await track(h, id, { phase: "done", l1TxHash: RELEASE_TX })
    h.l1.deposit = deposited(98n)

    await settlePositionMoves(h.deps)
    const { move: record, state } = await stateOf(h, id)
    expect(state).toEqual({ kind: "done" })
    expect(record).toMatchObject({
      phase: "claimed",
      l1: { releaseTx: RELEASE_TX, depositTx: RELEASE_TX },
      deposit: { amount: 98n, inboxIndex: 3n },
    })
    expect(h.account.balances.get(DAI_PORTAL)).toBe(598n)
    expect(h.account.balances.get(VAULT_PORTAL)).toBe(0n)
  })

  it("claims a deposit seen before the tracker marks the release", async () => {
    const h = harness()
    const { id } = await move(h, "in", 100n)
    await track(h, id, { phase: "finalizing_l1" })
    h.l1.deposit = deposited(98n)

    await settlePositionMoves(h.deps)
    expect((await stateOf(h, id)).move.phase).toBe("claimed")
    expect(h.account.balances.get(VAULT_PORTAL)).toBe(138n)
  })

  it("keeps the deposit seen when the claim fails, and claims it on the next pass", async () => {
    const h = harness()
    const { id } = await move(h, "in", 100n)
    await track(h, id, { phase: "done" })
    h.l1.deposit = deposited()
    const claim = h.account.claim
    h.account.claim = async () => {
      throw new Error("message not yet in the inbox")
    }

    await expect(settlePositionMoves(h.deps)).rejects.toThrow()
    expect((await h.deps.moves.get(id))?.phase).toBe("depositSeen")
    h.account.claim = claim
    await settlePositionMoves(h.deps)
    expect((await h.deps.moves.get(id))?.phase).toBe("claimed")
  })

  it("fails a move whose withdrawal is gone, and waits on one a reorg dropped", async () => {
    const h = harness()
    const gone = await move(h, "in", 10n)
    const dropped = await move(h, "in", 10n)
    await h.deps.withdrawals.remove(gone.id)
    await track(h, dropped.id, { phase: "failed", droppedBurn: true })

    await settlePositionMoves(h.deps)
    expect(await h.deps.moves.get(gone.id)).toMatchObject({
      phase: "failed",
      failure: { code: "withdrawal.interrupted" },
    })
    expect((await h.deps.moves.get(dropped.id))?.phase).toBe("burning")
  })

  it("settles a move another instance opened, from the same database", async () => {
    const first = harness()
    const { id } = await move(first, "in", 100n)

    const second = harness(first.backend)
    expect((await second.deps.moves.open()).map((r: PositionMoveRecord) => r.id)).toEqual([id])
    await track(second, id, { phase: "done" })
    second.l1.deposit = deposited()
    await settlePositionMoves(second.deps)

    const third = harness(first.backend)
    expect((await third.deps.moves.get(id))?.phase).toBe("claimed")
  })
})
