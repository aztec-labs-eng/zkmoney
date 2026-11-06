import { describe, expect, it, vi } from "vitest"
import { selectMoveState } from "../../../src/engine/moveState"
import type { MoveRecord } from "../../../src/engine/moveTransition"
import type { WithdrawalPatch } from "../../../src/engine/withdrawalTransition"
import { planHoldingMove, runMove } from "../../../src/core/services/moves/moveFlows"
import { settleMoves } from "../../../src/core/services/moves/settleMoves"
import { MOVE_SCAN_MARGIN, MOVE_SCAN_SPAN } from "../../../src/core/services/moves/scanCursor"
import { holdingCatalog } from "../../../src/engine/holdings"
import { DAI_PORTAL, deposited, harness, RELEASE_TX, VAULT_PORTAL, RECOVERY_TX } from "./fixtures"
import { ETH_VAULT_PORTAL, ETH_YIELD_DEPLOYMENT, ETH_YIELD_LISTING } from "./fixtures"
import { WETH_LISTING, WETH_PORTAL } from "./fixtures"
import { ESCROW, SKY_DEPLOYMENT, SKY_ESCROW_LISTING, SKY_EXECUTOR, SUSDS_PORTAL } from "./fixtures"
import type { Harness } from "./fixtures"
import { RELAYER_MAX_PENDING_AGE_MS } from "../../../src/engine/moveState"

/** The escrow's holding alone: the retired Sky escrow, with no engine holding on its shares. */
const escrowHarness = () =>
  harness(
    undefined,
    undefined,
    holdingCatalog(SKY_DEPLOYMENT, { portal: DAI_PORTAL }, [SKY_ESCROW_LISTING]),
  )

async function move(
  h: Harness,
  direction: "in" | "out",
  amount: bigint,
  holding = "fea-vault-mock",
) {
  return runMove(h.deps, await planHoldingMove(h.deps, holding, direction, amount))
}

/** The tracker's part: the burn's withdrawal at `fields.phase`. */
const track = (h: Harness, id: string, fields: Omit<WithdrawalPatch, "reorgEpoch">) =>
  h.deps.withdrawals.apply(id, { type: "patch", fields })

async function stateOf(h: Harness, id: string, now = 1_000) {
  const move = (await h.deps.moves.get(id))!
  const withdrawal = (await h.deps.withdrawals.get(id))!
  return { move, state: selectMoveState(move, withdrawal, now) }
}

describe("runMove", () => {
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
    const plan = await planHoldingMove(h.deps, "fea-vault-mock", "in", 100n)
    await expect(runMove(h.deps, plan)).rejects.toBe(h.account.burnFails)

    const [record] = h.deps.moves.list.get().records
    expect((await stateOf(h, record!.id)).state.kind).toBe("failed")
    await settleMoves(h.deps)
    expect((await h.deps.moves.get(record!.id))?.phase).toBe("failed")
  })

  it("drops the move with its seed when the node refuses the burn for a conflicting note", async () => {
    const h = harness()
    h.account.burnFails = new Error(`Nullifier conflict with existing tx 0x${"cc".repeat(32)}`)
    const plan = await planHoldingMove(h.deps, "fea-vault-mock", "in", 100n)
    await expect(runMove(h.deps, plan)).rejects.toMatchObject({ code: "tx.failed" })

    expect(h.deps.moves.list.get().records).toEqual([])
    expect(h.deps.withdrawals.list.get().records).toEqual([])
  })

  it("names why a holding cannot move", async () => {
    const h = harness()
    await expect(planHoldingMove(h.deps, "nope", "in", 1n)).rejects.toMatchObject({
      code: "holding.unknown",
    })
    await expect(planHoldingMove(h.deps, "fea-vault-psm", "in", 1n)).rejects.toMatchObject({
      code: "holding.noRoute",
    })
  })
})

describe("settleMoves", () => {
  it("stores the terms' limits while the release waits, which reads as delayed", async () => {
    const h = harness()
    const { id } = await move(h, "out", 40n)
    await track(h, id, { phase: "finalizing_l1" })
    h.l1.limits = { ...h.l1.limits, maxRedeem: 0n }

    await settleMoves(h.deps)
    const { move: record, state } = await stateOf(h, id)
    expect(record).toMatchObject({ phase: "burned", observed: { maxRedeem: 0n } })
    expect(state).toEqual({ kind: "delayed", reason: "illiquidVault", dropped: false })

    h.l1.limits = { ...h.l1.limits, maxRedeem: 100n }
    await settleMoves(h.deps)
    expect((await stateOf(h, id)).state).toEqual({ kind: "pending" })
  })

  it("carries a released move through its deposit and claim in one pass", async () => {
    const h = harness()
    const { id } = await move(h, "out", 40n)
    await track(h, id, { phase: "done", l1TxHash: RELEASE_TX })
    h.l1.deposit = deposited(98n)

    await settleMoves(h.deps)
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

  it("searches one span per pass, from where the last pass stopped", async () => {
    const h = harness()
    const { id } = await move(h, "out", 40n)
    await track(h, id, { phase: "done", l1TxHash: RELEASE_TX })
    h.l1.head = 7n + 2n * MOVE_SCAN_SPAN
    h.l1.deposit = { ...deposited(98n), blockNumber: 7n + MOVE_SCAN_SPAN + 1n }
    const searches = vi.spyOn(h.routes, "findDeposit")

    await settleMoves(h.deps)
    expect(await h.deps.moves.get(id)).toMatchObject({
      phase: "released",
      scannedTo: 7n + MOVE_SCAN_SPAN - 1n,
    })
    await settleMoves(h.deps)
    expect((await h.deps.moves.get(id))?.phase).toBe("claimed")
    expect(searches.mock.calls.map(([, args]) => [args.fromBlock, args.toBlock])).toEqual([
      [7n, 7n + MOVE_SCAN_SPAN - 1n],
      [7n + MOVE_SCAN_SPAN, 7n + 2n * MOVE_SCAN_SPAN - 1n],
    ])
  })

  it("searches the margin behind the head again, and nothing past the head", async () => {
    const h = harness()
    const { id } = await move(h, "out", 40n)
    await track(h, id, { phase: "done", l1TxHash: RELEASE_TX })
    const searches = vi.spyOn(h.routes, "findDeposit")
    h.l1.head = 3n
    await settleMoves(h.deps)
    expect(searches).not.toHaveBeenCalled()
    expect((await h.deps.moves.get(id))?.scannedTo).toBeUndefined()

    h.l1.head = 7n + 2n * MOVE_SCAN_MARGIN
    await settleMoves(h.deps)
    expect((await h.deps.moves.get(id))?.scannedTo).toBe(7n + MOVE_SCAN_MARGIN)
    h.l1.deposit = { ...deposited(98n), blockNumber: 7n + MOVE_SCAN_MARGIN + 1n }
    await settleMoves(h.deps)
    expect((await h.deps.moves.get(id))?.phase).toBe("claimed")
  })

  it("claims a yield holding's move out into its spot base", async () => {
    const listings = [WETH_LISTING, ETH_YIELD_LISTING]
    const catalog = holdingCatalog(ETH_YIELD_DEPLOYMENT, { portal: DAI_PORTAL }, listings)
    const h = harness(undefined, undefined, catalog)
    h.account.balances.set(ETH_VAULT_PORTAL, 40n)
    const { id } = await move(h, "out", 40n, "fea-vault-eth")
    expect(await h.deps.withdrawals.get(id)).toMatchObject({
      deployment: { portal: ETH_VAULT_PORTAL },
    })
    await track(h, id, { phase: "done", l1TxHash: RELEASE_TX })
    h.l1.deposit = deposited(38n)

    await settleMoves(h.deps)
    expect(h.account.balances.get(WETH_PORTAL)).toBe(38n)
    expect(h.account.balances.get(DAI_PORTAL)).toBe(500n)
  })

  it("claims a deposit seen before the tracker marks the release", async () => {
    const h = harness()
    const { id } = await move(h, "in", 100n)
    await track(h, id, { phase: "finalizing_l1" })
    h.l1.deposit = deposited(98n)

    await settleMoves(h.deps)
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

    await expect(settleMoves(h.deps)).rejects.toThrow()
    expect((await h.deps.moves.get(id))?.phase).toBe("depositSeen")
    h.account.claim = claim
    await settleMoves(h.deps)
    expect((await h.deps.moves.get(id))?.phase).toBe("claimed")
  })

  it("fails a move whose withdrawal is gone, and waits on one a reorg dropped", async () => {
    const h = harness()
    const gone = await move(h, "in", 10n)
    const dropped = await move(h, "in", 10n)
    await h.deps.withdrawals.remove(gone.id)
    await track(h, dropped.id, { phase: "failed", droppedBurn: true })

    await settleMoves(h.deps)
    expect(await h.deps.moves.get(gone.id)).toMatchObject({
      phase: "failed",
      failure: { code: "withdrawal.interrupted" },
    })
    expect((await h.deps.moves.get(dropped.id))?.phase).toBe("burning")
  })

  it("carries the other moves on when one's holding is gone, then rejects the pass", async () => {
    const listings = [WETH_LISTING, ETH_YIELD_LISTING]
    const both = holdingCatalog(ETH_YIELD_DEPLOYMENT, { portal: DAI_PORTAL }, listings)
    const first = harness(undefined, undefined, both)
    first.account.balances.set(ETH_VAULT_PORTAL, 40n)
    const gone = await move(first, "out", 40n, "fea-vault-eth")
    const kept = await move(first, "in", 100n, "fea-token-weth")

    const wethOnly = holdingCatalog(ETH_YIELD_DEPLOYMENT, { portal: DAI_PORTAL }, [WETH_LISTING])
    const second = harness(first.backend, undefined, wethOnly)
    await track(second, kept.id, { phase: "done", l1TxHash: RELEASE_TX })
    second.l1.deposit = deposited(98n)
    await expect(settleMoves(second.deps)).rejects.toMatchObject({ code: "holding.unknown" })
    expect((await second.deps.moves.get(kept.id))?.phase).toBe("claimed")
    expect((await second.deps.moves.get(gone.id))?.phase).toBe("burning")
  })

  it("keeps an escrow move burned until its escrow runs, then claims its deposit", async () => {
    const h = escrowHarness()
    const { id } = await move(h, "out", 30n, "fea-sky-sandbox")
    expect(h.account.burned).toEqual([[SUSDS_PORTAL, "out", ESCROW]])
    expect(await h.deps.withdrawals.get(id)).toMatchObject({
      recipient: ESCROW,
      deployment: { portal: SUSDS_PORTAL, executor: SKY_EXECUTOR },
    })
    const record = (await h.deps.moves.get(id))!
    expect(record).toMatchObject({
      rail: "skyEscrow",
      escrow: { address: ESCROW, tip: 1n },
      route: { steps: ["deployAndExecute"], payloadBytes: 64 },
    })
    // The release paid the escrow; nobody has run it yet.
    await track(h, id, { phase: "done", l1TxHash: RELEASE_TX, minedAt: 1_000 })
    h.l1.deposit = deposited(28n)
    await settleMoves(h.deps)
    const waiting = await stateOf(h, id, 1_000 + RELAYER_MAX_PENDING_AGE_MS)
    expect(waiting.move).toMatchObject({ phase: "burned", observed: { at: 1_000 } })
    expect(waiting.state).toEqual({ kind: "delayed", reason: "relayerDropped", dropped: true })

    h.l1.escrowRan = true
    await settleMoves(h.deps)
    expect((await stateOf(h, id)).move).toMatchObject({
      phase: "claimed",
      l1: { releaseTx: RELEASE_TX, depositTx: RELEASE_TX },
    })
    expect(h.account.balances.get(DAI_PORTAL)).toBe(528n)
    expect(h.account.claimed.has(3n)).toBe(true)
  })

  it("asks a waiting escrow move's outcome one span per pass, from its cursor, until it runs", async () => {
    const h = escrowHarness()
    const { id } = await move(h, "out", 30n, "fea-sky-sandbox")
    const { scanFrom } = (await h.deps.moves.get(id))!
    await track(h, id, { phase: "done", l1TxHash: RELEASE_TX, minedAt: 1_000 })
    // The escrow has waited across several spans of blocks; no pass asks for more than one.
    h.l1.head = scanFrom + 3n * MOVE_SCAN_SPAN
    await settleMoves(h.deps)
    const first = scanFrom + MOVE_SCAN_SPAN - 1n
    expect((await stateOf(h, id)).move).toMatchObject({ phase: "burned", scannedTo: first })
    expect(h.l1.outcomeRanges).toEqual([{ from: scanFrom, to: first }])
    await settleMoves(h.deps)
    expect((await stateOf(h, id)).move).toMatchObject({ scannedTo: first + MOVE_SCAN_SPAN })
    expect(h.l1.outcomeRanges[1]).toEqual({ from: first + 1n, to: first + MOVE_SCAN_SPAN })

    // The run, and its deposit, in the third span: the deposit search starts in that same span.
    h.l1.escrowRan = true
    h.l1.deposit = { ...deposited(28n), blockNumber: first + 2n * MOVE_SCAN_SPAN }
    await settleMoves(h.deps)
    expect((await stateOf(h, id)).move).toMatchObject({ phase: "claimed" })
  })

  it("settles a spent escrow move another device recovered as recovered", async () => {
    const h = escrowHarness()
    const { id } = await move(h, "out", 30n, "fea-sky-sandbox")
    await track(h, id, { phase: "done", l1TxHash: RELEASE_TX, minedAt: 1_000 })
    h.l1.deposit = deposited(28n)
    h.l1.escrowRecovered = { txHash: RECOVERY_TX, to: `0x${"7a".repeat(20)}`, at: 5_000 }
    await settleMoves(h.deps)
    expect((await stateOf(h, id)).move).toMatchObject({
      phase: "recovered",
      recoveredTo: `0x${"7a".repeat(20)}`,
      l1: { recoveryTx: RECOVERY_TX },
    })
    expect(h.account.claimed.size).toBe(0)
  })

  it("refuses a move in through the escrow", async () => {
    const h = escrowHarness()
    await expect(move(h, "in", 10n, "fea-sky-sandbox")).rejects.toMatchObject({
      code: "holding.exitOnly",
    })
  })

  it("settles a move another instance opened, from the same database", async () => {
    const first = harness()
    const { id } = await move(first, "in", 100n)

    const second = harness(first.backend)
    expect((await second.deps.moves.open()).map((r: MoveRecord) => r.id)).toEqual([id])
    await track(second, id, { phase: "done" })
    second.l1.deposit = deposited()
    await settleMoves(second.deps)

    const third = harness(first.backend)
    expect((await third.deps.moves.get(id))?.phase).toBe("claimed")
  })
})
