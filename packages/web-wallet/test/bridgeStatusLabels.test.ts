/**
 * The status a bridge record shows on its feed row and in its detail modal. What is pinned is the
 * distinctions the wording has to keep — a sweep in flight against one still waiting, the legs of a
 * releasing withdrawal that wait on the same thing, and the released withdrawal that carries no
 * badge at all — plus the rule that a row and its sheet never contradict each other, not the wording
 * itself.
 */
import { describe, expect, it } from "vitest"
import type { Hex } from "viem"
import type { SIPADepositPhase, SIPADepositRecord } from "@obsidion/front-core"
import { depositRowStatusLabel } from "../src/ui/screens/activityView"
import { depositStatus } from "../src/ui/screens/DepositDetailModal"
import { WITHDRAWAL_PHASE_LABEL } from "../src/ui/screens/WithdrawalDetailModal"

const SWEEP_TX = `0x${"5e".repeat(32)}` as Hex

const deposit = (phase: SIPADepositPhase, sweepTxHash?: Hex): SIPADepositRecord =>
  ({
    sipaAddress: `0x${"11".repeat(20)}`,
    recipientL2Address: `0x${"0a".repeat(32)}`,
    messageSecret: "0x01",
    recipientHash: "0x02",
    recoveryAddress: `0x${"bb".repeat(20)}`,
    l1ChainId: 11155111,
    amount: "18",
    tokenSymbol: "DAI",
    phase,
    startTime: 1,
    sweepTxHash,
  } as SIPADepositRecord)

const DEPOSIT_PHASES: SIPADepositPhase[] = [
  "resolved",
  "funding",
  "funded",
  "broadcast",
  "sweeping",
  "pendingClaim",
  "claimed",
  "recovered",
  "recoverable",
  "failed",
]

describe("depositStatus", () => {
  it("names the sweep as under way only where a sweep transaction exists", () => {
    // `sweeping` is set from "balance present, no sweep event" alone, so the phase alone proves
    // nothing is in flight.
    expect(depositStatus(deposit("sweeping")).label).toBe("Waiting to be swept")
    expect(depositStatus(deposit("sweeping", SWEEP_TX)).label).toBe("Sweeping into Aztec")
  })

  it("hands every phase a record can hold both a label and a badge", () => {
    for (const phase of DEPOSIT_PHASES) {
      const status = depositStatus(deposit(phase))
      expect(status.label, phase).toBeTruthy()
      expect(status.badge, phase).toBeTruthy()
    }
  })
})

describe("depositRowStatusLabel", () => {
  it("leads with the recovery a deposit needs, over where it sits", () => {
    expect(depositRowStatusLabel(deposit("recoverable"))).toBe("Needs recovery")
  })

  it("calls everything still moving pending", () => {
    for (const phase of ["broadcast", "sweeping", "pendingClaim"] as const) {
      expect(depositRowStatusLabel(deposit(phase)), phase).toBe("Pending")
    }
  })

  it("names each settled phase that never credited, and badges the one that did with nothing", () => {
    expect(depositRowStatusLabel(deposit("claimed"))).toBeUndefined()
    expect(depositRowStatusLabel(deposit("recovered"))).toBe("Recovered")
    expect(depositRowStatusLabel(deposit("failed"))).toBe("Failed")
  })

  it("never contradicts the sheet: a badged phase reads the same word in both", () => {
    // The sheet refines the row on the phases still in flight ("Sweeping into Aztec" under a row's
    // "Pending"), so what has to match is every phase the row names outright.
    for (const phase of DEPOSIT_PHASES) {
      const row = depositRowStatusLabel(deposit(phase))
      if (!row || row === "Pending") continue
      expect(depositStatus(deposit(phase)).label, phase).toBe(row)
    }
  })
})

describe("WITHDRAWAL_PHASE_LABEL", () => {
  it("gives the legs between the burn and the release one shared wait", () => {
    const releasing = ["l2_mined", "awaiting_proven", "finalizing_l1"] as const
    expect(new Set(releasing.map((phase) => WITHDRAWAL_PHASE_LABEL[phase])).size).toBe(1)
  })

  it("separates the unmined burn, the failure, and the released withdrawal that shows nothing", () => {
    expect(WITHDRAWAL_PHASE_LABEL.done).toBeUndefined()
    expect(WITHDRAWAL_PHASE_LABEL.submitting).toBeTruthy()
    expect(WITHDRAWAL_PHASE_LABEL.submitting).not.toBe(WITHDRAWAL_PHASE_LABEL.l2_mined)
    expect(WITHDRAWAL_PHASE_LABEL.failed).toBeTruthy()
    expect(WITHDRAWAL_PHASE_LABEL.failed).not.toBe(WITHDRAWAL_PHASE_LABEL.finalizing_l1)
  })
})
