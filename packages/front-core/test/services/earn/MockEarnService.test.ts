/**
 * The mock Earn rail against the port: a move's phase follows its start time on the profile's
 * clock, so fake timers walk it and a second service over the same storage resumes it; quotes
 * apply the placeholder fees and every limit; the position is booked from what landed; and each
 * script plays out its branch. Home is never debited.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import type { Address } from "viem"
import { InMemoryStorageAdapter } from "../../__test-helpers__/InMemoryStorageAdapter"
import {
  EARN_MOCK_STORAGE_KEY,
  createMockEarnService,
  type MockEarnOptions,
  type MockEarnService,
} from "../../../src/core/services/earn/MockEarnService"
import {
  EARN_MOCK_APY,
  EARN_MOCK_TIMELINES,
  type EarnMockProfile,
  type EarnMockScript,
  type EarnMockSpeed,
} from "../../../src/core/services/earn/mockProfiles"
import { sharesToDai } from "../../../src/core/services/earn/earnMath"
import {
  EARN_RELEASE_DELAYED_MS,
  EARN_ESCROW_STUCK_MS,
} from "../../../src/core/services/earn/earnMoveView"
import type { EarnMove, EarnMovePhase } from "../../../src/core/services/earn/types"

const DAI = 10n ** 18n
const SECOND = 1000
const MINUTE = 60 * SECOND
const HOUR = 60 * MINUTE
const T0 = Date.UTC(2026, 5, 1, 12)
const HOME = 10_000n * DAI
const L1 = "0x1234567890abcdef1234567890abcdef12345678" as Address
const HASH = /^0x[0-9a-f]{64}$/

const FAST = EARN_MOCK_TIMELINES.fast
const STAKE_LADDER: EarnMovePhase[] = [
  "submitting",
  "l2_mined",
  "awaiting_proven",
  "finalizing_l1",
  "released",
  "executingEscrow",
  "pendingClaim",
  "claimed",
]

function profile(speed: EarnMockSpeed, ...scripts: EarnMockScript[]): EarnMockProfile {
  return { speed, scripts: new Set(scripts) }
}

let storage: InMemoryStorageAdapter
let stops: Array<() => void>

function service(
  speed: EarnMockSpeed,
  scripts: EarnMockScript[] = [],
  options: Partial<MockEarnOptions> = {},
): MockEarnService {
  const svc = createMockEarnService(storage, {
    profile: profile(speed, ...scripts),
    homeBalanceAtomic: () => HOME,
    ...options,
  })
  stops.push(svc.start())
  return svc
}

/** Fake time forward, letting the store's writes settle between timers. */
const advance = (ms: number) => vi.advanceTimersByTimeAsync(ms)

/** A fast stake: the pre-mine stages take about a second of fake time before it resolves. */
async function fastStake(svc: MockEarnService, amount = 1000n * DAI): Promise<EarnMove> {
  const pending = svc.stake(amount)
  await advance(FAST.submitting)
  return pending
}

beforeEach(() => {
  vi.useFakeTimers()
  vi.setSystemTime(T0)
  storage = new InMemoryStorageAdapter()
  stops = []
})

afterEach(() => {
  for (const stop of stops) stop()
  vi.useRealTimers()
})

describe("MockEarnService", () => {
  it("resumes an old saved escrow hold without changing its amounts or losing its exit hash", async () => {
    const legacy = {
      id: "legacy-savings-move",
      kind: "stake",
      startTime: T0 - 60_000,
      inputAtomic: "1000000000000000000000",
      inputSymbol: "DAI",
      inputDecimals: 18,
      fees: {
        exitTip: "100000000000000000",
        exitCut: "100000000000000000",
        arrivalFee: "350000000000000000",
        total: "550000000000000000",
      },
      arrival: {
        daiNetAtomic: "999450000000000000000",
        sharesAtomic: "900000000000000000000",
        sharePriceAtomic: "1110500000000000000",
      },
      recipient: L1,
      holdAt: "sweeping",
      extraMs: { sweeping: 125 },
      hashes: { sweep: `0x${"ab".repeat(32)}` },
    }
    await storage.setItem(EARN_MOCK_STORAGE_KEY, JSON.stringify({ [legacy.id]: legacy }))
    const svc = service("instant")
    await svc.load()
    expect(svc.get(legacy.id)).toMatchObject({
      phase: "executingEscrow",
      inputAtomic: 1000n * DAI,
      fees: {
        releaseTip: DAI / 10n,
        portalCut: DAI / 10n,
        escrowTip: (35n * DAI) / 100n,
        total: (55n * DAI) / 100n,
      },
      hashes: { escrowRun: legacy.hashes.sweep },
      arrival: { daiNetAtomic: (99945n * DAI) / 100n, settled: false },
    })
    const saved = JSON.parse((await storage.getItem(EARN_MOCK_STORAGE_KEY))!)[legacy.id]
    expect(saved.holdAt).toBe("executingEscrow")
    expect(saved.extraMs).toEqual({ executingEscrow: 125 })
    expect(saved.fees).not.toHaveProperty("arrivalFee")
    expect(saved.hashes).not.toHaveProperty("sweep")
    const restarted = service("instant")
    await restarted.load()
    expect(restarted.get(legacy.id)).toEqual(svc.get(legacy.id))
    await restarted.runExit(legacy.id, { kind: "escrowRun" })
    await advance(126)
    expect(restarted.get(legacy.id)?.phase).toBe("claimed")
    expect(restarted.getSnapshot().position?.sharesAtomic).toBe(900n * DAI)
  })

  describe("clock", () => {
    it("lands an instant stake as claimed on the next turn and books it", async () => {
      const svc = service("instant")
      const move = await svc.stake(1000n * DAI)
      await advance(1)
      expect(move.phase).toBe("claimed")
      expect(move.id).toMatch(/^earn_[0-9a-z]+_[0-9a-z]+$/)
      expect(move.endTime).toBe(T0)
      expect(move.arrival?.settled).toBe(true)
      expect(move.hashes.l2Tx).toMatch(HASH)
      expect(move.hashes.l1Release).toMatch(HASH)
      expect(move.hashes.escrowRun).toMatch(HASH)
      expect(move.hashes.claim).toBe(`claim_${move.id}`)
      const { position } = svc.getSnapshot()
      expect(position?.sharesAtomic).toBe(move.arrival?.sharesAtomic)
      expect(position?.costBasisAtomic).toBe(1000n * DAI - move.fees!.total)
    })

    it("walks a fast stake through every phase in order, one list change per step", async () => {
      const svc = service("fast")
      const seen: string[] = []
      svc.onListChanged(([move]) => {
        const state = move.stage ? `${move.phase}/${move.stage}` : move.phase
        if (seen[seen.length - 1] !== state) seen.push(state)
      })
      // Resolves as the last stage ends, which is the instant the burn counts as mined.
      const move = await fastStake(svc)
      expect(move.phase).toBe("l2_mined")
      expect(move.hashes.l2Tx).toMatch(HASH)
      await advance(40 * SECOND)
      expect(seen).toEqual([
        "submitting/building",
        "submitting/proving",
        "submitting/submitting",
        ...STAKE_LADDER.slice(1),
      ])
      expect(svc.get(move.id)?.phase).toBe("claimed")
      const total = STAKE_LADDER.reduce((sum, phase) => sum + FAST[phase], 0)
      expect(svc.get(move.id)?.endTime).toBe(T0 + total)
    })

    it("resumes mid-phase from storage after a reload", async () => {
      const first = service("fast")
      const move = await fastStake(first)
      await advance(5 * SECOND)
      expect(first.get(move.id)?.phase).toBe("awaiting_proven")

      const second = service("fast")
      await second.load()
      const resumed = second.get(move.id)
      expect(resumed?.phase).toBe("awaiting_proven")
      expect(resumed?.phaseEnteredAt).toBe(T0 + FAST.submitting + FAST.l2_mined)
      expect(resumed?.hashes.l2Tx).toBe(move.hashes.l2Tx)
      await advance(40 * SECOND)
      expect(second.get(move.id)?.phase).toBe("claimed")
      expect(second.get(move.id)?.endTime).toBe(first.get(move.id)?.endTime)
    })

    it("stops its timers with the function start() returned", async () => {
      const svc = service("fast")
      await fastStake(svc)
      stops.pop()!()
      expect(vi.getTimerCount()).toBe(0)
    })

    it("reads the rate every 20 s and prices shares at the mock APY", async () => {
      const svc = service("realistic")
      await svc.load()
      const before = svc.getSnapshot()
      expect(before.rate?.apy).toBe(EARN_MOCK_APY)
      expect(before.rate?.readAt).toBe(T0)
      await advance(19 * SECOND)
      expect(svc.getSnapshot().rate?.readAt).toBe(T0)
      await advance(SECOND)
      expect(svc.getSnapshot().rate?.readAt).toBe(T0 + 20 * SECOND)
      const price = Number(svc.getSnapshot().position!.sharePriceAtomic) / 1e18
      expect(price).toBeGreaterThan(1.05)
      expect(price).toBeLessThan(1.05 * 1.055)
    })

    it("scales the delayed and stuck clocks for the fast profile", () => {
      expect(service("realistic").viewOptions().thresholds?.release).toBe(EARN_RELEASE_DELAYED_MS)
      const fast = service("fast").viewOptions()
      expect(fast.thresholds?.release).toBe(EARN_RELEASE_DELAYED_MS / 100)
      expect(fast.thresholds?.escrowRun).toBe(EARN_ESCROW_STUCK_MS / 100)
      expect(fast.expectedMs?.finalizing_l1).toBe(FAST.finalizing_l1)
    })
  })

  describe("quote", () => {
    it("charges the placeholder fees per kind and reports the floor", async () => {
      const svc = service("instant")
      const stake = await svc.quote("stake", 1000n * DAI)
      expect(stake.fees).toEqual({
        releaseTip: DAI / 10n,
        portalCut: DAI / 10n,
        escrowTip: (35n * DAI) / 100n,
        total: (55n * DAI) / 100n,
      })
      expect(stake.netAtomic).toBe(1000n * DAI - stake.fees.total)
      expect(stake.sharesEstimateAtomic).toBeGreaterThan(0n)
      expect(stake.limits.floorAtomic).toBe(DAI)
      expect(stake.limits.sponsorship).toBe("ok")
      expect(stake.ok).toBe(true)
      expect(stake.steps.map((step) => step.label)).toEqual([
        "Sent on Aztec",
        "Releasing to Ethereum",
        "Converting to savings",
        "Added to Earn",
      ])

      const exitL1 = await svc.quote("exit-l1", DAI, L1)
      expect(exitL1.fees).toEqual({ releaseTip: DAI / 10n, portalCut: 0n, total: DAI / 10n })
      expect(exitL1.steps).toHaveLength(3)
      const exitL2 = await svc.quote("exit-l2", DAI)
      expect(exitL2.fees.total).toBe((55n * DAI) / 100n)
    })

    it("fails the floor, the public limit and the protocol ceiling", async () => {
      const svc = service("instant")
      const small = await svc.quote("stake", DAI / 2n)
      expect(small.limits.floor).toBe("below")
      expect(small.ok).toBe(false)

      const big = await svc.quote("stake", 3000n * DAI)
      expect(big.limits.publicLimit).toBe("over")
      expect(big.ok).toBe(false)

      const huge = await svc.quote("exit-l2", 20_000n * DAI)
      expect(huge.limits.protocolCeiling).toBe("over")
      expect(huge.ok).toBe(false)
    })

    it("caps a stake at Home less fees, the public limit or the capacity", async () => {
      const rich = service("instant")
      const quote = await rich.quote("stake", 100n * DAI)
      expect(quote.limits.maxAtomic).toBe(2500n * DAI)
      expect(quote.limits.capacity).toEqual({ status: "fits", availableAtomic: 48_250n * DAI })

      const poor = service("instant", [], { homeBalanceAtomic: () => 100n * DAI })
      expect((await poor.quote("stake", 50n * DAI)).limits.maxAtomic).toBe(
        100n * DAI - (55n * DAI) / 100n,
      )
      expect((await poor.quote("stake", 100n * DAI)).ok).toBe(false)

      const capped = service("instant", ["cap"])
      const short = await capped.quote("stake", 500n * DAI)
      expect(short.limits.capacity?.status).toBe("short")
      expect(short.limits.capacity?.availableAtomic).toBe(400n * DAI)
      expect(short.limits.capacity?.refillMs).toBeGreaterThan(0)
      expect(short.limits.maxAtomic).toBe(400n * DAI)
      expect(short.ok).toBe(false)
      expect((await capped.quote("stake", 300n * DAI)).ok).toBe(true)
    })

    it("caps withdrawal Max at the public limit when the position is larger", async () => {
      const svc = service("instant")
      await svc.stake(2000n * DAI)
      await svc.stake(2000n * DAI)
      const shares = svc.getSnapshot().position!.sharesAtomic
      const full = await svc.quote("exit-l2", shares)
      expect(full.limits.publicLimit).toBe("over")
      expect(full.limits.maxAtomic).toBeLessThan(shares)
      const max = await svc.quote("exit-l2", full.limits.maxAtomic!)
      expect(max.ok).toBe(true)
      expect(sharesToDai(max.inputAtomic, max.sharePriceAtomic)).toBeLessThanOrEqual(2500n * DAI)
    })

    it("lets an exit spend the shares held and no more", async () => {
      const svc = service("instant")
      await svc.stake(1000n * DAI)
      const shares = svc.getSnapshot().position!.sharesAtomic
      const quote = await svc.quote("exit-l2", shares)
      expect(quote.ok).toBe(true)
      expect(quote.limits.maxAtomic).toBe(shares)
      expect(quote.netAtomic).toBe(sharesToDai(shares, quote.sharePriceAtomic) - (55n * DAI) / 100n)
      expect((await svc.quote("exit-l2", shares + 1n)).ok).toBe(false)
    })
  })

  describe("position", () => {
    it("keeps a streak through top-ups, partial exits and reload, then restarts after an empty balance", async () => {
      const svc = service("instant")
      const first = await svc.stake(1000n * DAI)
      expect(svc.getSnapshot().position?.earningSince).toBe(first.endTime)
      vi.setSystemTime(T0 + 7 * 24 * HOUR)
      await svc.refresh()
      await svc.stake(100n * DAI)
      await svc.exitToL2(svc.getSnapshot().position!.sharesAtomic / 2n)
      expect(svc.getSnapshot().position?.earningSince).toBe(first.endTime)

      const restored = service("instant")
      await restored.load()
      expect(restored.getSnapshot().position?.earningSince).toBe(first.endTime)
      await restored.exitToL2(restored.getSnapshot().position!.sharesAtomic)
      expect(restored.getSnapshot().position?.earningSince).toBeUndefined()
      vi.setSystemTime(T0 + 8 * 24 * HOUR)
      const next = await restored.stake(100n * DAI)
      expect(restored.getSnapshot().position?.earningSince).toBe(next.endTime)
      expect(next.endTime).toBeGreaterThan(first.endTime!)
    })

    it("starts only after arrival and can preview milestone ages on the fast profile", async () => {
      const svc = service("fast")
      await fastStake(svc)
      expect(svc.getSnapshot().position?.earningSince).toBeUndefined()
      for (const days of [7, 30, 100]) {
        await svc.seed(days)
        await svc.refresh()
        expect(svc.getSnapshot().position?.earningSince).toBe(Date.now() - days * 24 * HOUR)
      }
    })

    it("books cost basis at claim and takes a pro rata slice on exit", async () => {
      const svc = service("instant")
      const stake = await svc.stake(1000n * DAI)
      const shares = stake.arrival!.sharesAtomic!
      const basis = 1000n * DAI - stake.fees!.total
      expect(svc.getSnapshot().position?.costBasisAtomic).toBe(basis)

      const exit = await svc.exitToL2(shares / 2n)
      await advance(1)
      expect(exit.phase).toBe("claimed")
      expect(exit.inputSymbol).toBe("zk-sUSDS")
      const { position } = svc.getSnapshot()
      expect(position?.sharesAtomic).toBe(shares - shares / 2n)
      expect(position?.costBasisAtomic).toBe(basis - (basis * (shares / 2n)) / shares)
      expect(position?.valueAtomic).toBe(
        sharesToDai(position!.sharesAtomic, position!.sharePriceAtomic),
      )
    })

    it("grows the value between reads without touching the cost basis", async () => {
      const svc = service("instant")
      await svc.stake(1000n * DAI)
      const before = svc.getSnapshot().position!
      await advance(HOUR)
      const after = svc.getSnapshot().position!
      expect(after.sharesAtomic).toBe(before.sharesAtomic)
      expect(after.costBasisAtomic).toBe(before.costBasisAtomic)
      expect(after.valueAtomic).toBeGreaterThan(before.valueAtomic)
    })
  })

  describe("capabilities and snapshot", () => {
    it("moves no funds, and only the figma script lights recurring", () => {
      const plain = service("instant")
      expect(plain.capabilities).toEqual({
        exitToL1: false,
        rawSusds: false,
        recurring: false,
        liveEstimate: true,
        growthFigure: true,
        movesFunds: false,
      })
      const figma = service("instant", ["figma"])
      expect(figma.capabilities.recurring).toBe(true)
      expect(figma.capabilities.movesFunds).toBe(false)
    })

    it("keeps no Home debit on the snapshot and hydrates on load", async () => {
      const svc = service("instant")
      expect(svc.getSnapshot()).toEqual({
        position: null,
        rate: null,
        health: { sky: "ok", depositPortal: "ok", withdrawalPortal: "ok", readAt: T0 },
        hydrated: false,
      })
      const heard = vi.fn()
      svc.subscribe(heard)
      await svc.load()
      const snapshot = svc.getSnapshot()
      expect(snapshot.hydrated).toBe(true)
      expect(snapshot).not.toHaveProperty("homeDebitAtomic")
      expect(snapshot.position?.sharesAtomic).toBe(0n)
      expect(heard).toHaveBeenCalled()
    })
  })

  describe("scripts", () => {
    it("stalled: parks at finalizing_l1 until the second Check again", async () => {
      const svc = service("instant", ["stalled"])
      const move = await svc.stake(1000n * DAI)
      await advance(HOUR)
      expect(svc.get(move.id)?.phase).toBe("finalizing_l1")
      await svc.checkAgain(move.id)
      await advance(1)
      expect(svc.get(move.id)?.phase).toBe("finalizing_l1")
      await svc.checkAgain(move.id)
      await advance(1)
      expect(svc.get(move.id)?.phase).toBe("claimed")
    })

    it("stalled: a manual finalize stages over three seconds and lets the move on", async () => {
      const svc = service("fast", ["stalled"])
      const move = await fastStake(svc)
      await advance(30 * SECOND)
      expect(svc.get(move.id)?.phase).toBe("finalizing_l1")
      const onStage = vi.fn()
      const pending = svc.runExit(move.id, { kind: "finalize" }, { onStage })
      await advance(2 * SECOND)
      expect(onStage.mock.calls.map(([stage]) => stage)).toEqual([
        "signing",
        "awaiting-browser",
        "confirming",
      ])
      await advance(SECOND)
      const hash = await pending
      expect(hash).toMatch(HASH)
      expect(svc.get(move.id)?.hashes.finalize).toBe(hash)
      // The hold is off; the phase runs out its own clock and the rest of the ladder follows.
      await advance(2 * SECOND)
      expect(svc.get(move.id)?.phase).toBe("claimed")
    })

    it("stuck-escrow: waits for a manual execution before claiming", async () => {
      const svc = service("instant", ["stuck-escrow"])
      const move = await svc.stake(1000n * DAI)
      await advance(HOUR)
      expect(svc.get(move.id)?.phase).toBe("executingEscrow")
      const hash = await svc.runExit(move.id, { kind: "escrowRun" })
      await advance(1)
      expect(hash).toMatch(HASH)
      expect(svc.get(move.id)?.hashes.escrowRun).toBe(hash)
      expect(svc.get(move.id)?.phase).toBe("claimed")
    })

    it("stuck-escrow: a recovery ends the move at the chosen address, unbooked", async () => {
      const svc = service("instant", ["stuck-escrow"])
      const move = await svc.stake(1000n * DAI)
      const hash = await svc.runExit(move.id, { kind: "recover" }, { destination: L1 })
      const recovered = svc.get(move.id)!
      expect(recovered.phase).toBe("recovered")
      expect(recovered.recoveryTarget).toBe(L1)
      expect(recovered.hashes.recovery).toBe(hash)
      expect(recovered.endTime).toBe(T0)
      expect(svc.getSnapshot().position?.sharesAtomic).toBe(0n)
    })

    it("sky-paused: exits wait at finalizing_l1 and never release", async () => {
      const svc = service("instant", ["sky-paused"])
      expect(svc.getSnapshot().health.sky).toBe("paused")
      const stake = await svc.stake(1000n * DAI)
      expect(stake.phase).toBe("claimed")
      const exit = await svc.exitToL1(stake.arrival!.sharesAtomic!, L1)
      await advance(2 * HOUR)
      expect(svc.get(exit.id)?.phase).toBe("finalizing_l1")
      expect(svc.get(exit.id)?.recipient).toBe(L1)

      const hash = await svc.runExit(exit.id, { kind: "raw-susds" })
      expect(hash).toMatch(HASH)
      expect(svc.get(exit.id)?.phase).toBe("paid")
    })

    it("sky-paused: Sky resuming lets a parked exit run on", async () => {
      const svc = service("instant", ["sky-paused"])
      const stake = await svc.stake(1000n * DAI)
      const exit = await svc.exitToL2(stake.arrival!.sharesAtomic!)
      expect(svc.get(exit.id)?.phase).toBe("finalizing_l1")
      svc.setProfile(profile("instant"))
      await advance(1)
      expect(svc.getSnapshot().health.sky).toBe("ok")
      expect(svc.get(exit.id)?.phase).toBe("claimed")
    })

    it("fail: the stake rejects after proving and leaves a failed record", async () => {
      const svc = service("instant", ["fail"])
      const onStage = vi.fn()
      await expect(svc.stake(1000n * DAI, { onStage })).rejects.toThrow(
        "This move was interrupted before it finished. The amount is still in Home.",
      )
      expect(onStage.mock.calls.map(([stage]) => stage)).toEqual(["building", "proving"])
      const [move] = svc.list()
      expect(move.phase).toBe("failed")
      expect(move.error).toBe(
        "This move was interrupted before it finished. The amount is still in Home.",
      )
      expect(move.hashes.l2Tx).toBeUndefined()
      expect(svc.getSnapshot().position?.sharesAtomic).toBe(0n)
    })

    it("frozen: the withdrawal portal refuses exits and stakes still run", async () => {
      const svc = service("instant", ["frozen"])
      const stake = await svc.stake(1000n * DAI)
      expect(svc.getSnapshot().health.withdrawalPortal).toBe("frozen")
      await expect(svc.exitToL2(stake.arrival!.sharesAtomic!)).rejects.toThrow(
        "Withdrawals from Earn are frozen right now.",
      )
      expect(svc.list()).toHaveLength(1)
    })

    it("seeded: one claimed $1,000 stake from yesterday, once", async () => {
      const svc = service("instant", ["seeded"])
      await svc.load()
      const [seed] = svc.list()
      expect(svc.list()).toHaveLength(1)
      expect(seed.kind).toBe("stake")
      expect(seed.phase).toBe("claimed")
      expect(seed.inputAtomic).toBe(1000n * DAI)
      expect(seed.startTime).toBe(T0 - 24 * HOUR)
      expect(svc.getSnapshot().position?.sharesAtomic).toBe(seed.arrival?.sharesAtomic)

      const again = service("instant", ["seeded"])
      await again.load()
      expect(again.list()).toHaveLength(1)
    })

    it("reorg: demotes the last claimed stake for 30 s and drops the position with it", async () => {
      const svc = service("instant", ["seeded", "reorg"])
      await svc.load()
      const [move] = svc.list()
      expect(move.phase).toBe("pendingClaim")
      expect(move.reorgEpoch).toBe(1)
      expect(svc.getSnapshot().position?.sharesAtomic).toBe(0n)
      await advance(29 * SECOND)
      expect(svc.get(move.id)?.phase).toBe("pendingClaim")
      await advance(SECOND)
      expect(svc.get(move.id)?.phase).toBe("claimed")
      expect(svc.getSnapshot().position?.sharesAtomic).toBeGreaterThan(0n)
    })

    it("reset() drops every move and re-seeds", async () => {
      const svc = service("instant", ["seeded"])
      await svc.stake(500n * DAI)
      expect(svc.list()).toHaveLength(2)
      await svc.reset()
      expect(svc.list()).toHaveLength(1)
      expect(svc.list()[0].inputAtomic).toBe(1000n * DAI)
      expect(JSON.parse((await storage.getItem(EARN_MOCK_STORAGE_KEY))!)).toHaveProperty(
        svc.list()[0].id,
      )
    })
  })
})
