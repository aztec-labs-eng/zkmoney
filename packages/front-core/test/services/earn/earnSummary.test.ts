import { describe, expect, it } from "vitest"
import type { Address } from "viem"
import { earnSummary } from "../../../src/core/services/earn/earnSummary"
import { sharesToDai } from "../../../src/core/services/earn/earnMath"
import type {
  EarnCapabilities,
  EarnHealth,
  EarnMove,
  EarnMoveKind,
  EarnMovePhase,
  EarnPosition,
  EarnSnapshot,
} from "../../../src/core/services/earn/types"

const MIN = 60_000
const HOUR = 60 * MIN
const NOW = 1_700_000_000_000
const WAD = 10n ** 18n
const RECIPIENT = "0x1234567890abcdef1234567890abcdef12345678" as Address

const TOKEN = { l2Address: "0xabc", symbol: "zk-sUSDS", decimals: 18 }
const OK: EarnHealth = { sky: "ok", depositPortal: "ok", withdrawalPortal: "ok", readAt: NOW }
const RATE = { ssrRay: 10n ** 27n, apy: 0.055, readAt: NOW }

const CAPS: EarnCapabilities = {
  exitToL1: true,
  rawSusds: true,
  recurring: false,
  liveEstimate: true,
  growthFigure: true,
  movesFunds: false,
}

/** 1,000 shares at $1.05: $1,050 of value on a $1,000 cost basis, read at NOW. */
function position(overrides: Partial<EarnPosition> = {}): EarnPosition {
  const sharesAtomic = 1000n * WAD
  const sharePriceAtomic = (105n * WAD) / 100n
  return {
    token: TOKEN,
    sharesAtomic,
    sharePriceAtomic,
    valueAtomic: sharesToDai(sharesAtomic, sharePriceAtomic),
    costBasisAtomic: 1000n * WAD,
    readAt: NOW,
    live: true,
    ...overrides,
  }
}

function snapshot(overrides: Partial<EarnSnapshot> = {}): EarnSnapshot {
  return { position: position(), rate: RATE, health: OK, hydrated: true, ...overrides }
}

let seq = 0

/** A move that entered `phase` `agoMs` before NOW, started five minutes before that. */
function move(
  kind: EarnMoveKind,
  phase: EarnMovePhase,
  agoMs: number,
  overrides: Partial<EarnMove> = {},
): EarnMove {
  return {
    id: `earn_${++seq}`,
    kind,
    phase,
    startTime: NOW - agoMs - 5 * MIN,
    phaseEnteredAt: NOW - agoMs,
    inputAtomic: 1000n * WAD,
    inputSymbol: kind === "stake" ? "DAI" : TOKEN.symbol,
    inputDecimals: 18,
    recipient: RECIPIENT,
    hashes: {},
    ...overrides,
  }
}

const ids = (views: { move: EarnMove }[]) => views.map((v) => v.move.id)

describe("earnSummary", () => {
  it("reads empty before any shares are held", () => {
    const s = earnSummary(snapshot({ position: null }), [], CAPS, NOW)
    expect(s.funded).toBe(false)
    expect(s.valueAtomic).toBe(0n)
    expect(s.estimatedValueAtomic).toBe(0n)
    expect(s.growthAtomic).toBeNull()
    expect(s.pending).toEqual([])
    expect(s.attention).toEqual([])
    expect(s.inTransitToEarnAtomic).toBe(0n)
    expect(s.inTransitToHomeAtomic).toBe(0n)
    expect(s.canStake).toBe(true)
    expect(s.canExit).toBe(false)

    // A read position with no shares is empty too, and a position never read cannot stake yet.
    const zero = position({ sharesAtomic: 0n, valueAtomic: 0n, costBasisAtomic: 0n })
    expect(earnSummary(snapshot({ position: zero }), [], CAPS, NOW).funded).toBe(false)
    const unread = snapshot({ position: null, rate: null, hydrated: false })
    expect(earnSummary(unread, [], CAPS, NOW).canStake).toBe(false)
  })

  it("reads funded from the position and the rate", () => {
    const s = earnSummary(snapshot(), [], CAPS, NOW)
    expect(s.funded).toBe(true)
    expect(s.valueAtomic).toBe(1050n * WAD)
    expect(s.estimatedValueAtomic).toBe(1050n * WAD)
    expect(s.growthAtomic).toBe(50n * WAD)
    expect(s.apy).toBe(0.055)
    expect(s.apyLabel).toBe("5.5% APY")
    expect(s.canStake).toBe(true)
    expect(s.canExit).toBe(true)
  })

  it("has no rate words while the rate is unknown", () => {
    const s = earnSummary(snapshot({ rate: null }), [], CAPS, NOW)
    expect(s.apy).toBeNull()
    expect(s.apyLabel).toBeNull()
    expect(s.estimatedValueAtomic).toBe(s.valueAtomic)
  })

  it("keeps a pending stake out of the headline and on its own in-transit line", () => {
    const stake = move("stake", "finalizing_l1", 10 * MIN)
    const s = earnSummary(snapshot(), [stake], CAPS, NOW)
    expect(ids(s.pending)).toEqual([stake.id])
    expect(s.pending[0].fundsLocation).toBe("in-transit")
    expect(s.attention).toEqual([])
    expect(s.inTransitToEarnAtomic).toBe(stake.inputAtomic)
    expect(s.inTransitToHomeAtomic).toBe(0n)
    // The headline is the position at the last read, untouched by the move.
    expect(s.valueAtomic).toBe(1050n * WAD)
    expect(s.estimatedValueAtomic).toBe(1050n * WAD)
    expect(s.growthAtomic).toBe(50n * WAD)
  })

  it("counts only moves whose funds are in transit", () => {
    // Pre-mine: the amount is still in Home. Settled: it is in Earn.
    const submitting = move("stake", "submitting", 10_000)
    const claimed = move("stake", "claimed", HOUR, { endTime: NOW - HOUR })
    const s = earnSummary(snapshot(), [submitting, claimed], CAPS, NOW)
    expect(ids(s.pending)).toEqual([submitting.id])
    expect(s.inTransitToEarnAtomic).toBe(0n)
  })

  it("values an exit-l2 in transit at the quote's net figure, else at today's share price", () => {
    const quoted = move("exit-l2", "executingEscrow", 30_000, {
      inputAtomic: 500n * WAD,
      arrival: { daiNetAtomic: 524n * WAD, settled: false },
    })
    const unquoted = move("exit-l2", "l2_mined", 10 * MIN, { inputAtomic: 200n * WAD })
    const s = earnSummary(snapshot(), [quoted, unquoted], CAPS, NOW)
    // 200 shares at $1.05.
    expect(s.inTransitToHomeAtomic).toBe(524n * WAD + 210n * WAD)
    expect(s.inTransitToEarnAtomic).toBe(0n)

    // Without a position, the price fixed at submit prices the shares; with neither, nothing does.
    const fixed = move("exit-l2", "l2_mined", 10 * MIN, {
      inputAtomic: 200n * WAD,
      arrival: { sharePriceAtomic: (102n * WAD) / 100n, settled: false },
    })
    const none = move("exit-l2", "l2_mined", 10 * MIN, { inputAtomic: 200n * WAD })
    const noPosition = snapshot({ position: null })
    expect(earnSummary(noPosition, [fixed, none], CAPS, NOW).inTransitToHomeAtomic).toBe(204n * WAD)
  })

  it("never counts an exit to Ethereum toward Home", () => {
    const exit = move("exit-l1", "finalizing_l1", 10 * MIN)
    const s = earnSummary(snapshot(), [exit], CAPS, NOW)
    expect(ids(s.pending)).toEqual([exit.id])
    expect(s.inTransitToHomeAtomic).toBe(0n)
    expect(s.inTransitToEarnAtomic).toBe(0n)
  })

  it("lists a delayed move for attention while it stays pending", () => {
    const onTime = move("stake", "finalizing_l1", 10 * MIN)
    const delayed = move("stake", "finalizing_l1", 61 * MIN)
    const s = earnSummary(snapshot(), [onTime, delayed], CAPS, NOW)
    expect(ids(s.attention)).toEqual([delayed.id])
    expect(s.attention[0].delayed).toBe(true)
    expect(s.attention[0].exits.map((e) => e.kind)).toEqual(["check-again", "finalize"])
    expect(ids(s.pending)).toEqual([onTime.id, delayed.id])
  })

  it("lists recoverable and failed moves for attention, and only recoverable as pending", () => {
    const recoverable = move("stake", "recoverable", 10 * MIN)
    const failed = move("exit-l2", "failed", 20 * MIN, { endTime: NOW - 20 * MIN })
    const recovered = move("stake", "recovered", 30 * MIN, { endTime: NOW - 30 * MIN })
    const s = earnSummary(snapshot(), [recoverable, failed, recovered], CAPS, NOW)
    expect(ids(s.attention)).toEqual([recoverable.id, failed.id])
    expect(ids(s.pending)).toEqual([recoverable.id])
    expect(s.inTransitToEarnAtomic).toBe(0n)
  })

  it("orders pending and attention newest first", () => {
    const oldest = move("stake", "finalizing_l1", 70 * MIN)
    const newest = move("exit-l2", "executingEscrow", 6 * MIN)
    const middle = move("stake", "awaiting_proven", 65 * MIN)
    const s = earnSummary(snapshot(), [oldest, newest, middle], CAPS, NOW)
    expect(ids(s.pending)).toEqual([newest.id, middle.id, oldest.id])
    expect(ids(s.attention)).toEqual([newest.id, middle.id, oldest.id])
  })

  it("has no growth figure without a cost basis or the capability", () => {
    const unknownBasis = snapshot({ position: position({ costBasisAtomic: undefined }) })
    expect(earnSummary(unknownBasis, [], CAPS, NOW).growthAtomic).toBeNull()
    const noFigure = { ...CAPS, growthFigure: false }
    expect(earnSummary(snapshot(), [], noFigure, NOW).growthAtomic).toBeNull()
  })

  it("closes each action on its frozen portal", () => {
    const frozenOut = snapshot({ health: { ...OK, withdrawalPortal: "frozen" } })
    const out = earnSummary(frozenOut, [], CAPS, NOW)
    expect(out.canExit).toBe(false)
    expect(out.canStake).toBe(true)

    const frozenIn = snapshot({ health: { ...OK, depositPortal: "frozen" } })
    const into = earnSummary(frozenIn, [], CAPS, NOW)
    expect(into.canStake).toBe(false)
    expect(into.canExit).toBe(true)

    // A pause is not a freeze: both stay open.
    const paused = snapshot({ health: { ...OK, sky: "paused" } })
    expect(earnSummary(paused, [], CAPS, NOW)).toMatchObject({ canStake: true, canExit: true })
  })

  it("carries the value forward at the rate only as a live estimate", () => {
    const stale = snapshot({ position: position({ readAt: NOW - HOUR }) })
    const live = earnSummary(stale, [], CAPS, NOW)
    expect(live.valueAtomic).toBe(1050n * WAD)
    expect(live.estimatedValueAtomic).toBeGreaterThan(live.valueAtomic)
    // An hour at 5.5% is well under a cent per dollar.
    expect(live.estimatedValueAtomic - live.valueAtomic).toBeLessThan(WAD / 100n)
    // Growth stays at the read, not the estimate.
    expect(live.growthAtomic).toBe(50n * WAD)

    const noEstimate = earnSummary(stale, [], { ...CAPS, liveEstimate: false }, NOW)
    expect(noEstimate.estimatedValueAtomic).toBe(noEstimate.valueAtomic)
  })

  it("hands the connected wallet to each move's view", () => {
    const exit = move("exit-l1", "finalizing_l1", 61 * MIN)
    const paused = snapshot({ health: { ...OK, sky: "paused" } })
    const withWallet = earnSummary(paused, [exit], CAPS, NOW, { connectedL1Address: RECIPIENT })
    expect(withWallet.attention[0].exits.map((e) => e.kind)).toContain("raw-susds")
    const without = earnSummary(paused, [exit], CAPS, NOW)
    expect(without.attention[0].exits.map((e) => e.kind)).not.toContain("raw-susds")
  })

  it("scales the clocks through the view options, as the fast mock does", () => {
    const stake = move("stake", "finalizing_l1", 30_000)
    const fast = earnSummary(snapshot(), [stake], CAPS, NOW, { thresholds: { release: 10_000 } })
    expect(fast.attention.map((v) => v.move.id)).toEqual([stake.id])
    expect(earnSummary(snapshot(), [stake], CAPS, NOW).attention).toEqual([])
  })
})

describe("earning streak", () => {
  it.each([0, 1, 7, 30, 100])("counts %i completed days from the verified start", (days) => {
    const snap = snapshot({ position: position({ earningSince: NOW - days * 86_400_000 - 1234 }) })
    expect(earnSummary(snap, [], CAPS, NOW).streakDays).toBe(days)
  })

  it("does not invent a streak without a funded position and a valid date", () => {
    for (const pos of [
      null,
      position(),
      position({ sharesAtomic: 0n, earningSince: NOW - 86_400_000 }),
      position({ earningSince: NOW + 1 }),
      position({ earningSince: NaN }),
    ]) {
      expect(earnSummary(snapshot({ position: pos }), [], CAPS, NOW).streakDays).toBeNull()
    }
  })
})
