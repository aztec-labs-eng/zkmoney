/**
 * The withdrawal detail's waiting note: which wait each phase names, and where it names none. The
 * assertions pin what the note distinguishes — deducted or not, who can release, whose transaction
 * is outstanding — not the wording.
 */
import { describe, expect, it } from "vitest"
import type { Address, Hex } from "viem"
import type { WithdrawalRecord } from "@obsidion/front-core"
import { waitingNote } from "../src/features/withdraw/waitingNote"

const HOUR = 60 * 60 * 1000
const L2_TX = `0x${"0a".repeat(32)}` as Hex
const FINALIZE_TX = `0x${"0b".repeat(32)}` as Hex

const record = (patch: Partial<WithdrawalRecord> = {}): WithdrawalRecord => ({
  localId: "wdraw_1",
  recipient: `0x${"dd".repeat(20)}` as Address,
  recipientProvenance: "saved-recipient",
  amount: "210",
  tokenSymbol: "DAI",
  phase: "submitting",
  startTime: Date.now() - 60_000,
  ...patch,
})

/** Past the delay threshold, so the manual finalize is on offer. */
const delayed = (patch: Partial<WithdrawalRecord>): WithdrawalRecord =>
  record({ startTime: Date.now() - 5 * HOUR, phaseEnteredAt: Date.now() - 4 * HOUR, ...patch })

describe("waitingNote", () => {
  it("names the unmined Aztec transaction while the amount is still the user's", () => {
    const note = waitingNote(record({ phase: "submitting" }))!
    expect(note).toMatch(/Aztec/)
    expect(note).toMatch(/still in your balance/)
  })

  it("names the proof, and the release it unlocks, on both pre-proof phases", () => {
    const mined = waitingNote(record({ phase: "l2_mined", l2TxHash: L2_TX }))!
    const proving = waitingNote(record({ phase: "awaiting_proven", l2TxHash: L2_TX }))!
    // Both wait on the same thing, so they say the same thing.
    expect(proving).toBe(mined)
    expect(mined).toMatch(/proven/)
    expect(mined).toMatch(/deducted/)
    expect(mined).toMatch(/released to the recipient/)
    expect(mined).not.toMatch(/yourself/)
  })

  it("names the relayer's single release transaction once the burn is proven", () => {
    const note = waitingNote(record({ phase: "finalizing_l1", l2TxHash: L2_TX }))!
    expect(note).toMatch(/relayer/)
    expect(note).toMatch(/deducted/)
    // Nothing to offer yet — the wait is still within normal.
    expect(note).not.toMatch(/yourself/)
  })

  it("offers the manual send only where the record is delayed enough to allow it", () => {
    const note = waitingNote(delayed({ phase: "finalizing_l1", l2TxHash: L2_TX }))!
    expect(note).toMatch(/relayer/)
    expect(note).toMatch(/yourself/)
  })

  it("names the user's own finalization once one is in flight, delayed or not", () => {
    const inFlight = waitingNote(
      delayed({ phase: "finalizing_l1", l2TxHash: L2_TX, finalizeTxHash: FINALIZE_TX }),
    )!
    // A submitted release is what is waited on; no relayer, and no second send to offer.
    expect(inFlight).not.toMatch(/relayer/)
    expect(inFlight).not.toMatch(/yourself/)
    expect(inFlight).toMatch(/confirm/)
    expect(
      waitingNote(record({ phase: "finalizing_l1", l2TxHash: L2_TX, finalizeTxHash: FINALIZE_TX })),
    ).toBe(inFlight)
  })

  it("names the swap leg on a swap withdrawal's waiting notes", () => {
    const proving = waitingNote(
      record({ phase: "awaiting_proven", l2TxHash: L2_TX, swapOutput: "ETH" }),
    )!
    const relaying = waitingNote(
      record({ phase: "finalizing_l1", l2TxHash: L2_TX, swapOutput: "ETH" }),
    )!
    expect(proving).toMatch(/swapped to ETH/)
    expect(relaying).toMatch(/swapped to ETH/)
    // The direct route promises the recipient the release itself — no swap to mention.
    expect(waitingNote(record({ phase: "finalizing_l1", l2TxHash: L2_TX }))).not.toMatch(/swapped/)
  })

  it("explains nothing about a released withdrawal", () => {
    expect(
      waitingNote(record({ phase: "done", l2TxHash: L2_TX, endTime: Date.now() })),
    ).toBeUndefined()
  })

  it("hands a failed withdrawal its own error, and stays silent without one", () => {
    expect(waitingNote(record({ phase: "failed", error: "Funding transaction reverted" }))).toBe(
      "Funding transaction reverted",
    )
    expect(waitingNote(record({ phase: "failed" }))).toBeUndefined()
  })
})
