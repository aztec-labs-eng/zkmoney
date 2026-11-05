import { describe, expect, it, vi } from "vitest"
import type { VaultMoveBurn } from "@obsidion/sdk"
import type { Hex } from "viem"
import { memoryBackend } from "../../../src/engine/memoryBackend"
import { startRuntime } from "../../../src/engine/runtime"
import { memoryStore } from "../../../src/engine/store"
import {
  buildPositionMove,
  runPositionMove,
} from "../../../src/core/services/positions/positionMoveFlows"
import {
  REPLAY_CLOCK_MARGIN_MS,
  replayPositionMoves,
} from "../../../src/core/services/positions/replayPositionMoves"
import {
  positionsPasses,
  positionsTasks,
  settlePositionMoves,
} from "../../../src/core/services/positions/settlePositionMoves"
import { resource } from "../../../src/engine/resource"
import {
  DAI_PORTAL,
  deposited,
  EXECUTOR,
  harness,
  PSM_PORTAL,
  VAULT,
  VAULT_PORTAL,
} from "./fixtures"
import type { Harness } from "./fixtures"

const COMMITMENT = `0x${"0c".repeat(32)}` as Hex
const BURNED_AT = REPLAY_CLOCK_MARGIN_MS + 5_000

const burn = (byte: string, over: Partial<VaultMoveBurn> = {}): VaultMoveBurn => ({
  txHash: `0x${byte.repeat(32)}`,
  timestampMs: BURNED_AT,
  executor: EXECUTOR,
  amount: 60n,
  nonce: `0x${byte.repeat(32)}` as Hex,
  calls: [
    { target: EXECUTOR, call: "erc4626Deposit" },
    { target: EXECUTOR, call: "portalDeposit" },
  ],
  payloadBytes: 800,
  vault: VAULT,
  destination: VAULT_PORTAL,
  recipientCommitment: COMMITMENT,
  ...over,
})

/** A move in and a move out, made on another device: the account's burns, and their deposits. */
function pastMoves(h: Harness) {
  h.account.burns.set(DAI_PORTAL, [burn("01")])
  h.account.burns.set(VAULT_PORTAL, [burn("02", { amount: 20n, destination: DAI_PORTAL })])
  h.l1.deposits = { in: deposited(55n), out: { ...deposited(19n), inboxIndex: 4n } }
}

describe("replayPositionMoves", () => {
  it("rebuilds a fresh device's past moves, and the settle pass claims their deposits", async () => {
    const h = harness()
    pastMoves(h)

    expect(await replayPositionMoves(h.deps)).toBe(2)
    expect(await h.deps.moves.get(`replayed-0x${"01".repeat(32)}`)).toMatchObject({
      featureId: "fea-vault-mock",
      direction: "in",
      amount: 60n,
      phase: "depositSeen",
      route: { steps: ["erc4626Deposit", "portalDeposit"], payloadBytes: 800 },
      scanFrom: 5n,
      startTime: BURNED_AT,
      replayedFrom: `0x${"01".repeat(32)}`,
      deposit: { inboxIndex: 3n, amount: 55n },
    })

    await settlePositionMoves(h.deps)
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
    const built = await runPositionMove(
      h.deps,
      await buildPositionMove(h.deps, "fea-vault-mock", "in", 100n),
    )
    pastMoves(h)
    h.account.burns.get(DAI_PORTAL)!.push(burn("03", { nonce: built.nonce }))

    expect(await replayPositionMoves(h.deps)).toBe(2)
    expect(await replayPositionMoves(h.deps)).toBe(0)
    expect(h.deps.moves.list.get().records).toHaveLength(3)
  })

  it("passes over a burn of no listed route, or one another account's secret opens", async () => {
    const h = harness()
    h.account.burns.set(DAI_PORTAL, [
      burn("04", { destination: PSM_PORTAL }),
      burn("05", { executor: `0x${"e9".repeat(20)}` }),
      burn("06", { vault: `0x${"b9".repeat(20)}` }),
      burn("07", { recipientCommitment: `0x${"0d".repeat(32)}` }),
    ])

    expect(await replayPositionMoves(h.deps)).toBe(0)
    expect(h.deps.moves.list.get().records).toEqual([])
  })

  it("keeps a move whose deposit is not made yet released, until a settle pass finds it", async () => {
    const h = harness()
    h.account.burns.set(DAI_PORTAL, [burn("08")])

    await replayPositionMoves(h.deps)
    const id = `replayed-0x${"08".repeat(32)}`
    expect((await h.deps.moves.get(id))?.phase).toBe("released")

    h.l1.deposit = deposited(55n)
    await settlePositionMoves(h.deps)
    await settlePositionMoves(h.deps)
    expect((await h.deps.moves.get(id))?.phase).toBe("claimed")
  })
})

describe("positionsReplay", () => {
  it("replays once and marks movesReplayed, after a failed read too", async () => {
    const h = harness(memoryBackend())
    pastMoves(h)
    const reads = vi.spyOn(h.account, "moveBurns").mockRejectedValueOnce(new Error("PXE sync"))
    const mark = vi.fn()
    const wallet = resource("wallet", { from: [], backoff: "manual" }, async () => ({}))
    const [, replay] = positionsTasks(positionsPasses(h.deps), { wallet, milestones: { mark } })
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
