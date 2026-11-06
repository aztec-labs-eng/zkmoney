import { describe, expect, it, vi } from "vitest"
import type { MoveBurn } from "@obsidion/sdk"
import type { Hex } from "viem"
import { memoryBackend } from "../../../src/engine/memoryBackend"
import { selectMoveState } from "../../../src/engine/moveState"
import { startRuntime } from "../../../src/engine/runtime"
import { memoryStore } from "../../../src/engine/store"
import { planHoldingMove, runMove } from "../../../src/core/services/moves/moveFlows"
import { REPLAY_CLOCK_MARGIN_MS, replayMoves } from "../../../src/core/services/moves/replayMoves"
import { movesPasses, settleMoves } from "../../../src/core/services/moves/settleMoves"
import { movesServiceTasks } from "../../../src/core/services/moves/openMoves"
import { resource } from "../../../src/engine/resource"
import { holdingCatalog } from "../../../src/engine/holdings"
import {
  DAI_PORTAL,
  deposited,
  ESCROW,
  ETH_VAULT_PORTAL,
  ETH_YIELD_DEPLOYMENT,
  ETH_YIELD_LISTING,
  EXECUTOR,
  harness,
  PSM_PORTAL,
  SKY_DEPLOYMENT,
  SKY_ESCROW_LISTING,
  SKY_EXECUTOR,
  SKY_FACTORY,
  SKY_LISTING,
  SUSDS_PORTAL,
  VAULT_PORTAL,
  WETH_LISTING,
  WETH_PORTAL,
  RECOVERY_TX,
} from "./fixtures"
import type { Harness } from "./fixtures"

const COMMITMENT = `0x${"0c".repeat(32)}` as Hex
const BURNED_AT = REPLAY_CLOCK_MARGIN_MS + 5_000

const burn = (byte: string, over: Partial<MoveBurn> = {}): MoveBurn => ({
  txHash: `0x${byte.repeat(32)}`,
  withdrawalId: `0x${byte.repeat(32)}` as Hex,
  timestampMs: BURNED_AT,
  executor: EXECUTOR,
  amount: 60n,
  nonce: `0x${byte.repeat(32)}` as Hex,
  calls: [
    { target: EXECUTOR, call: "erc4626Deposit" },
    { target: EXECUTOR, call: "portalDeposit" },
  ],
  payloadBytes: 800,
  destination: VAULT_PORTAL,
  recipientCommitment: COMMITMENT,
  ...over,
})

/** A move in and a move out, made on another device: the account's burns, and their deposits. */
function pastMoves(h: Harness) {
  h.account.burns.set(DAI_PORTAL, [burn("01")])
  h.account.burns.set(VAULT_PORTAL, [burn("02", { amount: 20n, destination: DAI_PORTAL })])
  h.l1.released = true
  h.l1.deposits = { in: deposited(55n), out: { ...deposited(19n), inboxIndex: 4n } }
}

describe("replayMoves", () => {
  it("rebuilds a fresh device's past moves, and the settle pass claims their deposits", async () => {
    const h = harness()
    pastMoves(h)

    expect(await replayMoves(h.deps)).toBe(2)
    expect(await h.deps.moves.get(`replayed-0x${"01".repeat(32)}`)).toMatchObject({
      featureId: "fea-vault-mock",
      direction: "in",
      amount: 60n,
      phase: "depositSeen",
      route: { steps: ["erc4626Deposit", "portalDeposit"], payloadBytes: 800 },
      scanFrom: 5n,
      withdrawalId: `0x${"01".repeat(32)}`,
      startTime: BURNED_AT,
      replayedFrom: `0x${"01".repeat(32)}`,
      deposit: { inboxIndex: 3n, amount: 55n },
    })

    await settleMoves(h.deps)
    const phases = h.deps.moves.list.get().records.map((r) => [r.direction, r.phase, r.quote])
    expect(phases.sort()).toEqual([
      ["in", "claimed", undefined],
      ["out", "claimed", undefined],
    ])
    expect(h.account.balances.get(VAULT_PORTAL)).toBe(40n + 55n)
    expect(h.account.balances.get(DAI_PORTAL)).toBe(500n + 19n)
  })

  it("writes each move once, and leaves the moves this device built", async () => {
    const h = harness()
    const built = await runMove(h.deps, await planHoldingMove(h.deps, "fea-vault-mock", "in", 100n))
    pastMoves(h)
    h.account.burns.get(DAI_PORTAL)!.push(burn("03", { nonce: built.nonce }))

    expect(await replayMoves(h.deps)).toBe(2)
    expect(await replayMoves(h.deps)).toBe(0)
    expect(h.deps.moves.list.get().records).toHaveLength(3)
  })

  it("passes over a burn of no listed route, or one another account's secret opens", async () => {
    const h = harness()
    h.account.burns.set(DAI_PORTAL, [
      burn("04", { destination: PSM_PORTAL }),
      burn("05", { executor: `0x${"e9".repeat(20)}` }),
      burn("07", { recipientCommitment: `0x${"0d".repeat(32)}` }),
    ])

    expect(await replayMoves(h.deps)).toBe(0)
    expect(h.deps.moves.list.get().records).toEqual([])
  })

  it("reads a spot base's burns as moves into its yield holding and out of it", async () => {
    const listings = [WETH_LISTING, ETH_YIELD_LISTING]
    const catalog = holdingCatalog(ETH_YIELD_DEPLOYMENT, { portal: DAI_PORTAL }, listings)
    const h = harness(undefined, undefined, catalog)
    h.account.burns.set(WETH_PORTAL, [
      burn("09", { destination: ETH_VAULT_PORTAL }),
      burn("0a", { destination: DAI_PORTAL }),
    ])

    expect(await replayMoves(h.deps)).toBe(2)
    const moves = h.deps.moves.list.get().records.map((r) => [r.featureId, r.direction])
    expect(moves.sort()).toEqual([
      ["fea-token-weth", "out"],
      ["fea-vault-eth", "in"],
    ])
  })

  it("keeps a move whose deposit is not made yet released, until a settle pass finds it", async () => {
    const h = harness()
    h.l1.released = true
    h.account.burns.set(DAI_PORTAL, [burn("08")])

    await replayMoves(h.deps)
    const id = `replayed-0x${"08".repeat(32)}`
    const released = (await h.deps.moves.get(id))!
    expect(released.phase).toBe("released")
    expect(released.scannedTo).toBeUndefined()

    h.l1.head = 9n
    h.l1.deposit = { ...deposited(55n), blockNumber: 9n }
    await settleMoves(h.deps)
    expect((await h.deps.moves.get(id))?.phase).toBe("claimed")
  })

  it("keeps a move the relayer has not released burned, until a settle pass reads its release", async () => {
    const h = harness()
    h.l1.limits = { ...h.l1.limits, maxDeposit: 0n }
    h.account.burns.set(DAI_PORTAL, [burn("0b")])

    await replayMoves(h.deps)
    const id = `replayed-0x${"0b".repeat(32)}`
    const burned = (await h.deps.moves.get(id))!
    expect(burned).toMatchObject({ phase: "burned", withdrawalId: `0x${"0b".repeat(32)}` })
    expect(selectMoveState(burned, undefined, BURNED_AT).kind).toBe("pending")

    await settleMoves(h.deps)
    const observed = (await h.deps.moves.get(id))!
    expect(observed).toMatchObject({ phase: "burned", observed: { maxDeposit: 0n } })
    expect(selectMoveState(observed, undefined, BURNED_AT)).toMatchObject({ kind: "delayed" })

    h.l1.released = true
    h.l1.deposit = deposited(55n)
    await settleMoves(h.deps)
    expect((await h.deps.moves.get(id))?.phase).toBe("claimed")
  })
})

describe("replayMoves: the escrow rail", () => {
  const escrowBurn = (byte: string, over: Partial<MoveBurn> = {}): MoveBurn =>
    burn(byte, {
      executor: SKY_EXECUTOR,
      calls: [{ target: SKY_FACTORY, call: "deployAndExecute" }],
      payloadBytes: 64,
      destination: DAI_PORTAL,
      escrow: { factory: SKY_FACTORY, address: ESCROW, tip: 1n },
      ...over,
    })
  const skyHarness = (listings = [SKY_ESCROW_LISTING, SKY_LISTING]) =>
    harness(undefined, undefined, holdingCatalog(SKY_DEPLOYMENT, { portal: DAI_PORTAL }, listings))

  it("rebuilds an escrow move out from the escrow port's burns, with its escrow", async () => {
    const h = skyHarness()
    h.account.escrowBurns.set(SUSDS_PORTAL, [escrowBurn("11")])
    h.l1.released = true
    h.l1.escrowRan = true
    h.l1.deposit = deposited(19n)

    expect(await replayMoves(h.deps)).toBe(1)
    expect(await h.deps.moves.get(`replayed-0x${"11".repeat(32)}`)).toMatchObject({
      featureId: "fea-sky-sandbox",
      rail: "skyEscrow",
      escrow: { factory: SKY_FACTORY, address: ESCROW, tip: 1n },
      direction: "out",
      phase: "depositSeen",
      route: { steps: ["deployAndExecute"], payloadBytes: 64 },
    })
    await settleMoves(h.deps)
    expect(h.account.balances.get(DAI_PORTAL)).toBe(519n)
  })

  it("keeps a spent escrow move burned until its escrow runs", async () => {
    const h = skyHarness()
    h.account.escrowBurns.set(SUSDS_PORTAL, [escrowBurn("12")])
    h.l1.released = true

    await replayMoves(h.deps)
    const id = `replayed-0x${"12".repeat(32)}`
    expect((await h.deps.moves.get(id))?.phase).toBe("burned")
    await settleMoves(h.deps)
    expect((await h.deps.moves.get(id))?.phase).toBe("burned")

    h.l1.escrowRan = true
    h.l1.deposit = deposited(19n)
    await settleMoves(h.deps)
    expect((await h.deps.moves.get(id))?.phase).toBe("claimed")
  })

  it("writes a recovered escrow move as recovered, never released", async () => {
    const h = skyHarness()
    h.account.escrowBurns.set(SUSDS_PORTAL, [escrowBurn("17")])
    h.l1.released = true
    h.l1.escrowRecovered = { txHash: RECOVERY_TX, to: `0x${"7a".repeat(20)}`, at: 5_000 }
    h.l1.deposit = deposited(19n)

    expect(await replayMoves(h.deps)).toBe(1)
    const id = `replayed-0x${"17".repeat(32)}`
    expect(await h.deps.moves.get(id)).toMatchObject({
      phase: "recovered",
      recoveredTo: `0x${"7a".repeat(20)}`,
      l1: { recoveryTx: RECOVERY_TX },
      endTime: 5_000,
    })
    await settleMoves(h.deps)
    expect((await h.deps.moves.get(id))?.phase).toBe("recovered")
    expect(h.account.balances.get(DAI_PORTAL)).toBe(500n)
  })

  it("passes over another port's burns, and an escrow of another factory", async () => {
    const h = skyHarness()
    // The executor port reads the executor burns of the sUSDS bridge; an escrow burn is not its.
    h.account.burns.set(SUSDS_PORTAL, [escrowBurn("13")])
    // The escrow port reads its burns; one on an executor route, or another factory, is not its.
    h.account.escrowBurns.set(SUSDS_PORTAL, [
      burn("14", { destination: DAI_PORTAL }),
      escrowBurn("15", { escrow: { factory: `0x${"fb".repeat(20)}`, address: ESCROW, tip: 1n } }),
    ])

    expect(await replayMoves(h.deps)).toBe(0)
  })

  it("reads no escrow burn where no port serves the rail", async () => {
    const h = skyHarness()
    h.deps.routesFor = (rail) => (rail === "executor" ? h.routes : undefined)
    h.account.escrowBurns.set(SUSDS_PORTAL, [escrowBurn("16")])
    const reads = vi.spyOn(h.account, "moveBurns")

    expect(await replayMoves(h.deps)).toBe(0)
    expect(reads.mock.calls.every(([, rail]) => rail === "executor")).toBe(true)
  })
})

describe("movesReplay", () => {
  it("replays once and marks movesReplayed, after a failed read too", async () => {
    const h = harness(memoryBackend())
    pastMoves(h)
    const reads = vi.spyOn(h.account, "moveBurns").mockRejectedValueOnce(new Error("PXE sync"))
    const mark = vi.fn()
    const service = resource("moves", { from: [], backoff: "manual" }, async () => ({
      ...movesPasses(h.deps),
      readFigures: async () => {},
    }))
    const [replay] = movesServiceTasks(service, { mark })
    const runtime = startRuntime([replay!], {
      db: h.db,
      milestones: { after: async () => true, reached: () => true },
      visible: memoryStore(true).readonly,
    })
    try {
      await vi.waitFor(() => expect(mark).toHaveBeenCalledWith("movesReplayed"))
      expect(h.deps.moves.list.get().records).toEqual([])

      await runtime.wake(replay!)
      await vi.waitFor(() => expect(h.account.balances.get(DAI_PORTAL)).toBe(519n))
      expect(reads.mock.calls.length).toBeGreaterThan(1)
    } finally {
      runtime.stop()
    }
  })
})
