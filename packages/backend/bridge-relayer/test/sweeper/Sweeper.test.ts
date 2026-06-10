/**
 * Unit tests for the Sweeper tick logic (no chain — SweepManager is mocked).
 *
 * Covers the decision table:
 *   - funded + undeployed        → submitSweep
 *   - unfunded (balance 0)       → skip
 *   - balance below floor        → skip
 *   - already deployed           → skip
 *   - race lost (deploy reverts,
 *     then isAlreadyDeployed)    → no rethrow, stays handled
 *   - transient failure          → retried next tick
 *   - dedup within / across ticks
 */

import { describe, it, expect, beforeEach, vi } from "vitest"
import { Sweeper } from "../../src/sweeper/Sweeper.js"
import { rankOf } from "../../src/sweeper/rendezvous.js"
import type { PendingSweepIntent } from "../../src/sweeper/PendingSweepsClient.js"
import type { Address } from "viem"

const ADDR = ("0x" + "11".repeat(20)) as `0x${string}`

function intent(over: Partial<PendingSweepIntent> = {}): PendingSweepIntent {
  return {
    resolver: ("0x" + "cc".repeat(20)) as `0x${string}`,
    depositAddress: ADDR,
    salt: ("0x" + "22".repeat(32)) as `0x${string}`,
    recipientHash: ("0x" + "33".repeat(32)) as `0x${string}`,
    refundAddress: ("0x" + "44".repeat(20)) as `0x${string}`,
    signature: "",
    ...over,
  }
}

const noopLogger = { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn(), verbose: vi.fn() }

function makeSweeper(opts: {
  intents: PendingSweepIntent[]
  isAlreadyDeployed: ReturnType<typeof vi.fn>
  getDepositBalance: ReturnType<typeof vi.fn>
  submitSweep: ReturnType<typeof vi.fn>
  minSweepBalance?: bigint
  selfEoa?: Address
  relayerSet?: Address[]
  stealTimeoutMs?: number
  now?: () => number
}) {
  const sweepManager = {
    isAlreadyDeployed: opts.isAlreadyDeployed,
    getDepositBalance: opts.getDepositBalance,
    submitSweep: opts.submitSweep,
  } as never
  const sweeper = new Sweeper({
    sweepManager,
    fetchIntents: vi.fn(async () => opts.intents),
    logger: noopLogger as never,
    label: "test",
    pollIntervalMs: 1000,
    minSweepBalance: opts.minSweepBalance,
    selfEoa: opts.selfEoa,
    relayerSet: opts.relayerSet,
    stealTimeoutMs: opts.stealTimeoutMs,
    now: opts.now,
  })
  return sweeper
}

// Two-member set; pick the EOA that ranks `wantRank` for ADDR so tests can
// exercise primary vs backup behavior with real rendezvous ranking.
const EOA_A = ("0x" + "aa".repeat(20)) as Address
const EOA_B = ("0x" + "bb".repeat(20)) as Address
const SET = [EOA_A, EOA_B]
function eoaWithRank(wantRank: number): Address {
  return rankOf(EOA_A, SET, ADDR) === wantRank ? EOA_A : EOA_B
}

beforeEach(() => vi.clearAllMocks())

describe("Sweeper.tick", () => {
  it("sweeps a funded, undeployed deposit", async () => {
    const submitSweep = vi.fn(async () => ({ txHash: "0xabc", amount: 100n }))
    const sweeper = makeSweeper({
      intents: [intent()],
      isAlreadyDeployed: vi.fn(async () => false),
      getDepositBalance: vi.fn(async () => 100n),
      submitSweep,
    })

    await sweeper.tick()

    expect(submitSweep).toHaveBeenCalledTimes(1)
    expect(submitSweep).toHaveBeenCalledWith(intent().salt, intent().recipientHash, intent().refundAddress)
  })

  it("skips an unfunded deposit (balance 0)", async () => {
    const submitSweep = vi.fn()
    const sweeper = makeSweeper({
      intents: [intent()],
      isAlreadyDeployed: vi.fn(async () => false),
      getDepositBalance: vi.fn(async () => 0n),
      submitSweep,
    })

    await sweeper.tick()

    expect(submitSweep).not.toHaveBeenCalled()
  })

  it("skips a deposit below the min-sweep floor", async () => {
    const submitSweep = vi.fn()
    const sweeper = makeSweeper({
      intents: [intent()],
      isAlreadyDeployed: vi.fn(async () => false),
      getDepositBalance: vi.fn(async () => 5n),
      submitSweep,
      minSweepBalance: 10n,
    })

    await sweeper.tick()

    expect(submitSweep).not.toHaveBeenCalled()
  })

  it("skips an already-deployed deposit without checking balance", async () => {
    const submitSweep = vi.fn()
    const getDepositBalance = vi.fn()
    const sweeper = makeSweeper({
      intents: [intent()],
      isAlreadyDeployed: vi.fn(async () => true),
      getDepositBalance,
      submitSweep,
    })

    await sweeper.tick()

    expect(submitSweep).not.toHaveBeenCalled()
    expect(getDepositBalance).not.toHaveBeenCalled()
  })

  it("treats a lost race (revert then bytecode present) as a clean no-op", async () => {
    // undeployed at check time, funded, but deploy reverts; re-check shows deployed
    const isAlreadyDeployed = vi
      .fn()
      .mockResolvedValueOnce(false) // initial check
      .mockResolvedValueOnce(true) // post-revert confirm
    const submitSweep = vi.fn(async () => {
      throw new Error("execution reverted: already deployed")
    })
    const sweeper = makeSweeper({
      intents: [intent()],
      isAlreadyDeployed,
      getDepositBalance: vi.fn(async () => 100n),
      submitSweep,
    })

    await expect(sweeper.tick()).resolves.toBeUndefined() // no throw
    expect(submitSweep).toHaveBeenCalledTimes(1)

    // Stays handled: a second tick does not re-submit.
    await sweeper.tick()
    expect(submitSweep).toHaveBeenCalledTimes(1)
  })

  it("retries a transient failure on the next tick", async () => {
    const isAlreadyDeployed = vi.fn(async () => false) // never deployed (genuine failure)
    const submitSweep = vi
      .fn()
      .mockRejectedValueOnce(new Error("RPC timeout"))
      .mockResolvedValueOnce({ txHash: "0xdef", amount: 100n })
    const sweeper = makeSweeper({
      intents: [intent()],
      isAlreadyDeployed,
      getDepositBalance: vi.fn(async () => 100n),
      submitSweep,
    })

    await sweeper.tick() // fails, drops local claim
    await sweeper.tick() // retries, succeeds

    expect(submitSweep).toHaveBeenCalledTimes(2)
  })

  it("does not double-submit the same address within one feed", async () => {
    const submitSweep = vi.fn(async () => ({ txHash: "0xabc", amount: 100n }))
    const sweeper = makeSweeper({
      intents: [intent(), intent()], // same depositAddress twice
      isAlreadyDeployed: vi.fn(async () => false),
      getDepositBalance: vi.fn(async () => 100n),
      submitSweep,
    })

    await sweeper.tick()

    expect(submitSweep).toHaveBeenCalledTimes(1)
  })

  // ── Rendezvous ────────────────────────────────────────────────────────────

  it("the primary (rank 0) sweeps immediately even with a set", async () => {
    const submitSweep = vi.fn(async () => ({ txHash: "0xabc", amount: 100n }))
    const sweeper = makeSweeper({
      intents: [intent()],
      isAlreadyDeployed: vi.fn(async () => false),
      getDepositBalance: vi.fn(async () => 100n),
      submitSweep,
      relayerSet: SET,
      selfEoa: eoaWithRank(0),
      stealTimeoutMs: 20_000,
      now: () => 1000,
    })

    await sweeper.tick()

    expect(submitSweep).toHaveBeenCalledTimes(1)
  })

  it("a rank-1 backup waits stealTimeout before stealing", async () => {
    let clock = 1000
    const submitSweep = vi.fn(async () => ({ txHash: "0xabc", amount: 100n }))
    const sweeper = makeSweeper({
      intents: [intent()],
      isAlreadyDeployed: vi.fn(async () => false), // primary never sweeps (presumed dead)
      getDepositBalance: vi.fn(async () => 100n),
      submitSweep,
      relayerSet: SET,
      selfEoa: eoaWithRank(1),
      stealTimeoutMs: 20_000,
      now: () => clock,
    })

    await sweeper.tick() // waited 0 < 20000 → hold
    expect(submitSweep).not.toHaveBeenCalled()

    clock += 20_001
    await sweeper.tick() // waited > 20000, still undeployed → steal
    expect(submitSweep).toHaveBeenCalledTimes(1)
  })

  it("a rank-1 backup does NOT steal if the primary already swept", async () => {
    let clock = 1000
    const isAlreadyDeployed = vi
      .fn()
      .mockResolvedValueOnce(false) // tick 1: not yet
      .mockResolvedValueOnce(true) // tick 2: primary got it
    const submitSweep = vi.fn()
    const sweeper = makeSweeper({
      intents: [intent()],
      isAlreadyDeployed,
      getDepositBalance: vi.fn(async () => 100n),
      submitSweep,
      relayerSet: SET,
      selfEoa: eoaWithRank(1),
      stealTimeoutMs: 20_000,
      now: () => clock,
    })

    await sweeper.tick() // hold (not due)
    clock += 20_001
    await sweeper.tick() // due, but now deployed → skip

    expect(submitSweep).not.toHaveBeenCalled()
  })

  // ── Event-driven funding ────────────────────────────────────────────────

  it("sweeps on a funding event for a deposit the tick saw unfunded", async () => {
    let onFunded: (to: `0x${string}`) => void = () => {}
    let balance = 0n // unfunded at tick time
    const submitSweep = vi.fn(async () => ({ txHash: "0xabc", amount: 100n }))
    const sweeper = new Sweeper({
      sweepManager: {
        isAlreadyDeployed: vi.fn(async () => false),
        getDepositBalance: vi.fn(async () => balance),
        submitSweep,
      } as never,
      fetchIntents: vi.fn(async () => [intent()]),
      subscribeFunding: (h) => {
        onFunded = h
        return () => {}
      },
      logger: noopLogger as never,
      label: "test",
      pollIntervalMs: 1_000_000, // effectively no reconcile during the test
    })

    sweeper.start() // initial tick: balance 0 → no sweep, but watch set populated
    await new Promise((r) => setTimeout(r, 0))
    expect(submitSweep).not.toHaveBeenCalled()

    balance = 100n // funds arrive…
    onFunded(intent().depositAddress) // …and the Transfer event fires
    await new Promise((r) => setTimeout(r, 0))

    expect(submitSweep).toHaveBeenCalledTimes(1)
    sweeper.stop()
  })

  it("ignores a funding event for an unwatched address", async () => {
    let onFunded: (to: `0x${string}`) => void = () => {}
    const submitSweep = vi.fn()
    const sweeper = new Sweeper({
      sweepManager: {
        isAlreadyDeployed: vi.fn(async () => false),
        getDepositBalance: vi.fn(async () => 100n),
        submitSweep,
      } as never,
      fetchIntents: vi.fn(async () => [intent()]),
      subscribeFunding: (h) => {
        onFunded = h
        return () => {}
      },
      logger: noopLogger as never,
      label: "test",
      pollIntervalMs: 1_000_000,
    })

    sweeper.start()
    await new Promise((r) => setTimeout(r, 0))
    submitSweep.mockClear()

    onFunded(("0x" + "99".repeat(20)) as `0x${string}`) // not in the watch set
    await new Promise((r) => setTimeout(r, 0))

    expect(submitSweep).not.toHaveBeenCalled()
    sweeper.stop()
  })
})
