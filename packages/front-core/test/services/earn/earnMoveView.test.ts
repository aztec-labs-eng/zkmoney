import { describe, expect, it } from "vitest"
import type { Address, Hex } from "viem"
import {
  EARN_CREDIT_DELAYED_MS,
  EARN_EXPECTED_PHASE_MS,
  EARN_RELEASE_DELAYED_MS,
  EARN_SUBMIT_TIMEOUT_MS,
  EARN_ESCROW_STUCK_MS,
  earnMoveView,
  fundsLocationFor,
  isEarnMoveDelayed,
  type EarnMoveView,
} from "../../../src/core/services/earn/earnMoveView"
import { earnStepIndex } from "../../../src/core/services/earn/earnSteps"
import { EARN_TERMINAL_PHASES } from "../../../src/core/services/earn/types"
import type {
  EarnHealth,
  EarnMove,
  EarnMoveKind,
  EarnMovePhase,
} from "../../../src/core/services/earn/types"

const MIN = 60_000
const NOW = 1_700_000_000_000
const RECIPIENT = "0x1234567890abcdef1234567890abcdef12345678" as Address
const TX = ("0x" + "ab".repeat(32)) as Hex

const OK: EarnHealth = { sky: "ok", depositPortal: "ok", withdrawalPortal: "ok", readAt: NOW }
const SKY_PAUSED: EarnHealth = { ...OK, sky: "paused" }

const ALL_PHASES: EarnMovePhase[] = [
  "submitting",
  "l2_mined",
  "awaiting_proven",
  "finalizing_l1",
  "released",
  "executingEscrow",
  "pendingClaim",
  "claimed",
  "paid",
  "recoverable",
  "recovered",
  "failed",
]

/** A move that entered `phase` `agoMs` before NOW, started five minutes before that. */
function move(
  kind: EarnMoveKind,
  phase: EarnMovePhase,
  agoMs: number,
  overrides: Partial<EarnMove> = {},
): EarnMove {
  return {
    id: "earn_1",
    kind,
    phase,
    startTime: NOW - agoMs - 5 * MIN,
    phaseEnteredAt: NOW - agoMs,
    inputAtomic: 1000n * 10n ** 18n,
    inputSymbol: "DAI",
    inputDecimals: 18,
    recipient: RECIPIENT,
    hashes: {},
    ...overrides,
  }
}

function exitKinds(view: EarnMoveView): string[] {
  return view.exits.map((e) => e.kind)
}

describe("earnMoveView", () => {
  describe("delayed (derived, non-terminal)", () => {
    it("opens the release exits once finalizing_l1 has waited an hour", () => {
      const early = earnMoveView(move("stake", "finalizing_l1", 59 * MIN), NOW, OK)
      expect(early.delayed).toBe(false)
      expect(early.exits).toEqual([])

      const late = earnMoveView(move("stake", "finalizing_l1", 61 * MIN), NOW, OK)
      expect(late.delayed).toBe(true)
      expect(exitKinds(late)).toEqual(["check-again", "finalize"])
      expect(late.etaMs).toBeUndefined()

      // The clock is inclusive at the threshold, as `isWithdrawalDelayed` is.
      expect(isEarnMoveDelayed(move("stake", "finalizing_l1", EARN_RELEASE_DELAYED_MS), NOW)).toBe(
        true,
      )
    })

    it("offers only a re-poll before the release lands", () => {
      for (const phase of ["l2_mined", "awaiting_proven"] as const) {
        const view = earnMoveView(move("stake", phase, 61 * MIN), NOW, OK)
        expect(view.delayed).toBe(true)
        expect(exitKinds(view)).toEqual(["check-again"])
      }
    })

    it("treats a held escrow as recoverable after four minutes", () => {
      for (const phase of ["released", "executingEscrow"] as const) {
        const fresh = earnMoveView(move("stake", phase, 30_000), NOW, OK)
        expect(fresh.delayed).toBe(false)
        expect(fresh.exits).toEqual([])

        const stuck = earnMoveView(move("stake", phase, 5 * MIN), NOW, OK)
        expect(stuck.delayed).toBe(true)
        expect(exitKinds(stuck)).toEqual(["check-again", "escrowRun", "recover"])
      }
      expect(isEarnMoveDelayed(move("exit-l2", "executingEscrow", EARN_ESCROW_STUCK_MS), NOW)).toBe(
        true,
      )
    })

    it("flags a claim that has not landed in five minutes", () => {
      expect(isEarnMoveDelayed(move("stake", "pendingClaim", 4 * MIN), NOW)).toBe(false)
      const view = earnMoveView(move("stake", "pendingClaim", EARN_CREDIT_DELAYED_MS), NOW, OK)
      expect(view.delayed).toBe(true)
      expect(exitKinds(view)).toEqual(["check-again"])
    })

    it("never delays a pre-mine, recoverable or terminal move", () => {
      const ancient = 3 * 60 * MIN
      expect(isEarnMoveDelayed(move("stake", "submitting", EARN_SUBMIT_TIMEOUT_MS * 2), NOW)).toBe(
        false,
      )
      expect(isEarnMoveDelayed(move("stake", "recoverable", ancient), NOW)).toBe(false)
      for (const phase of EARN_TERMINAL_PHASES) {
        // `paid` ends only an exit-l1; every other terminal phase can end a stake.
        const kind = phase === "paid" ? "exit-l1" : "stake"
        const view = earnMoveView(move(kind, phase, ancient), NOW, OK)
        expect(view.delayed).toBe(false)
        expect(view.exits).toEqual([])
        expect(view.etaMs).toBeUndefined()
      }
    })

    it("scales every clock through opts.thresholds", () => {
      const thresholds = { release: 60_000, escrowRun: 5_000, credit: 10_000 }
      const cases: Array<[EarnMovePhase, number, number]> = [
        ["finalizing_l1", 59_000, 61_000],
        ["awaiting_proven", 59_000, 61_000],
        ["executingEscrow", 4_000, 5_000],
        ["pendingClaim", 9_000, 10_000],
      ]
      for (const [phase, before, after] of cases) {
        expect(isEarnMoveDelayed(move("stake", phase, before), NOW, thresholds)).toBe(false)
        expect(isEarnMoveDelayed(move("stake", phase, after), NOW, thresholds)).toBe(true)
        // Nowhere near the default clocks.
        expect(isEarnMoveDelayed(move("stake", phase, after), NOW)).toBe(false)
      }
      const view = earnMoveView(move("stake", "finalizing_l1", 61_000), NOW, OK, { thresholds })
      expect(exitKinds(view)).toEqual(["check-again", "finalize"])
      // A partial override keeps the other defaults.
      expect(
        isEarnMoveDelayed(move("stake", "executingEscrow", 5 * MIN), NOW, { release: 1 }),
      ).toBe(true)
    })
  })

  describe("exits", () => {
    it("offers recovery, and only recovery, on a recoverable move", () => {
      const view = earnMoveView(move("stake", "recoverable", 10 * MIN), NOW, OK)
      expect(exitKinds(view)).toEqual(["recover"])
      expect(view.etaMs).toBeUndefined()
      const inFlight = move("stake", "recoverable", 10 * MIN, { hashes: { recovery: TX } })
      expect(earnMoveView(inFlight, NOW, OK).exits).toEqual([])
    })

    it("does not offer an exit that is already in flight", () => {
      const finalizing = move("stake", "finalizing_l1", 61 * MIN, { hashes: { finalize: TX } })
      expect(exitKinds(earnMoveView(finalizing, NOW, OK))).toEqual(["check-again"])

      const swept = move("stake", "executingEscrow", 5 * MIN, { hashes: { escrowRun: TX } })
      expect(exitKinds(earnMoveView(swept, NOW, OK))).toEqual(["check-again", "recover"])

      const recovering = move("stake", "executingEscrow", 5 * MIN, { hashes: { recovery: TX } })
      expect(exitKinds(earnMoveView(recovering, NOW, OK))).toEqual(["check-again", "escrowRun"])
    })

    it("adds raw sUSDS on a delayed exit-l1 while Sky is paused and the recipient is connected", () => {
      const delayed = move("exit-l1", "finalizing_l1", 61 * MIN)
      const paused = earnMoveView(delayed, NOW, SKY_PAUSED, { connectedL1Address: RECIPIENT })
      expect(exitKinds(paused)).toEqual(["check-again", "finalize", "raw-susds"])

      // The address match ignores case.
      const upper = earnMoveView(delayed, NOW, SKY_PAUSED, {
        connectedL1Address: RECIPIENT.toUpperCase().replace("0X", "0x"),
      })
      expect(exitKinds(upper)).toContain("raw-susds")
    })

    it("withholds raw sUSDS without the pause, the delay or the recipient's wallet", () => {
      const delayed = move("exit-l1", "finalizing_l1", 61 * MIN)
      const other = `0x${"99".repeat(20)}`
      expect(
        exitKinds(earnMoveView(delayed, NOW, SKY_PAUSED, { connectedL1Address: other })),
      ).not.toContain("raw-susds")
      expect(exitKinds(earnMoveView(delayed, NOW, SKY_PAUSED))).not.toContain("raw-susds")
      expect(
        exitKinds(earnMoveView(delayed, NOW, OK, { connectedL1Address: RECIPIENT })),
      ).not.toContain("raw-susds")
      const early = move("exit-l1", "finalizing_l1", 30 * MIN)
      expect(earnMoveView(early, NOW, SKY_PAUSED, { connectedL1Address: RECIPIENT }).exits).toEqual(
        [],
      )
      const noRecipient = move("exit-l1", "finalizing_l1", 61 * MIN, { recipient: undefined })
      expect(
        exitKinds(earnMoveView(noRecipient, NOW, SKY_PAUSED, { connectedL1Address: RECIPIENT })),
      ).not.toContain("raw-susds")
    })

    it("never offers raw sUSDS on an exit-l2 or a stake", () => {
      for (const kind of ["exit-l2", "stake"] as const) {
        const delayed = move(kind, "finalizing_l1", 61 * MIN)
        const view = earnMoveView(delayed, NOW, SKY_PAUSED, { connectedL1Address: RECIPIENT })
        expect(exitKinds(view)).toEqual(["check-again", "finalize"])
      }
    })
  })

  describe("fundsLocationFor", () => {
    it("places every phase", () => {
      const table = Object.fromEntries(ALL_PHASES.map((p) => [p, fundsLocationFor(p)]))
      expect(table).toEqual({
        submitting: "source",
        l2_mined: "in-transit",
        awaiting_proven: "in-transit",
        finalizing_l1: "in-transit",
        released: "in-transit",
        executingEscrow: "in-transit",
        pendingClaim: "in-transit",
        claimed: "destination",
        paid: "destination",
        recoverable: "escrow",
        recovered: "external",
        failed: "source",
      })
    })

    it("is carried onto the view", () => {
      expect(earnMoveView(move("exit-l2", "executingEscrow", 0), NOW, OK).fundsLocation).toBe(
        "in-transit",
      )
      expect(earnMoveView(move("exit-l1", "paid", 0), NOW, OK).fundsLocation).toBe("destination")
    })
  })

  describe("etaMs", () => {
    it("counts the phase's expected time down from phaseEnteredAt and floors at zero", () => {
      expect(earnMoveView(move("stake", "finalizing_l1", 5 * MIN), NOW, OK).etaMs).toBe(10 * MIN)
      expect(earnMoveView(move("stake", "awaiting_proven", 10 * MIN), NOW, OK).etaMs).toBe(30 * MIN)
      expect(earnMoveView(move("stake", "executingEscrow", 20_000), NOW, OK).etaMs).toBe(40_000)
      expect(earnMoveView(move("stake", "submitting", 0), NOW, OK).etaMs).toBe(
        EARN_EXPECTED_PHASE_MS.submitting,
      )
      // Past the expectation but not yet delayed: no negative countdown.
      expect(earnMoveView(move("stake", "finalizing_l1", 20 * MIN), NOW, OK).etaMs).toBe(0)
    })

    it("follows a caller's expected map, as the fast mock's timeline", () => {
      const expectedMs = { finalizing_l1: 9_000, executingEscrow: 500 }
      const view = earnMoveView(move("stake", "finalizing_l1", 4_000), NOW, OK, { expectedMs })
      expect(view.etaMs).toBe(5_000)
      // Phases the map leaves out keep the defaults.
      expect(earnMoveView(move("stake", "pendingClaim", 0), NOW, OK, { expectedMs }).etaMs).toBe(
        MIN,
      )
    })
  })

  it("takes its step index from the earn ladder", () => {
    for (const kind of ["stake", "exit-l2", "exit-l1"] as const) {
      for (const phase of ["submitting", "finalizing_l1", "failed"] as const) {
        const view = earnMoveView(move(kind, phase, 0), NOW, OK)
        expect(view.stepIndex).toBe(earnStepIndex(kind, phase))
      }
    }
  })
})
