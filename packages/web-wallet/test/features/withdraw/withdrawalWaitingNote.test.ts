/**
 * The withdrawal detail's waiting note, in words. front-core's withdrawal wait decides which wait
 * each phase names; these pin what the words add to it: the chain the release goes to, the swap leg,
 * the release's timing, and the failure and recovery words handed in from elsewhere.
 */
import { describe, expect, it } from "vitest"
import type { Address, Hex } from "viem"
import type { WithdrawalRecord } from "@obsidion/front-core"
import { predictSwapEscrow } from "@obsidion/sdk"
import { releaseNote, waitingNote } from "../../../src/features/withdraw/waitingNote"

const HOUR = 60 * 60 * 1000
const L2_TX = `0x${"0a".repeat(32)}` as Hex

const RECIPIENT = `0x${"dd".repeat(20)}` as Address
const FACTORY = `0x${"fa".repeat(20)}` as Address
const NONCE = `0x${"77".repeat(32)}` as Hex
const COMMITMENT = `0x${"5a".repeat(32)}` as Hex
/** The legacy escrow the swap record below commits to. */
const ESCROW = predictSwapEscrow(FACTORY, {
  layout: "legacy",
  args: {
    route: 0,
    recipient: RECIPIENT,
    recoveryCommitment: COMMITMENT,
    relayerTip: 5n * 10n ** 18n,
    nonce: NONCE,
  },
})

const record = (patch: Partial<WithdrawalRecord> = {}): WithdrawalRecord => ({
  localId: "wdraw_1",
  recipient: RECIPIENT,
  recipientProvenance: "saved-recipient",
  amount: "210",
  tokenSymbol: "DAI",
  tokenDecimals: 18,
  phase: "submitting",
  startTime: Date.now() - 60_000,
  ...patch,
})

/** Past the delay threshold, so the manual finalize is on offer. */
const delayed = (patch: Partial<WithdrawalRecord>): WithdrawalRecord =>
  record({ startTime: Date.now() - 5 * HOUR, phaseEnteredAt: Date.now() - 4 * HOUR, ...patch })

describe("waitingNote", () => {
  it("says the withdrawal is being released to Ethereum before Ethereum accepts it", () => {
    const mined = waitingNote(record({ phase: "l2_mined", l2TxHash: L2_TX }))!
    expect(mined).toMatch(/released to Ethereum/)
    expect(mined).toMatch(/deducted/)
  })

  it("offers the manual send only where the record is delayed enough to allow it", () => {
    expect(waitingNote(record({ phase: "finalizing_l1", l2TxHash: L2_TX }))).not.toMatch(/yourself/)
    expect(waitingNote(delayed({ phase: "finalizing_l1", l2TxHash: L2_TX }))).toMatch(/yourself/)
  })

  it("names the swap leg on a swap withdrawal's waiting notes", () => {
    const relaying = waitingNote(
      record({ phase: "finalizing_l1", l2TxHash: L2_TX, swapOutput: "ETH" }),
    )!
    expect(relaying).toMatch(/swapped to ETH/)
    expect(waitingNote(record({ phase: "finalizing_l1", l2TxHash: L2_TX }))).not.toMatch(/swapped/)
  })

  it("hands a failed withdrawal its failure's words, and stays silent without one", () => {
    expect(
      waitingNote(record({ phase: "failed", failure: { code: "withdrawal.interrupted" } })),
    ).toBe(
      "This withdrawal was interrupted before it finished. The amount is still in your balance.",
    )
    expect(waitingNote(record({ phase: "failed" }))).toBeUndefined()
  })

  it("recoverable says why the swap cannot run and names the recovery exit", () => {
    const note = waitingNote(
      record({
        phase: "recoverable",
        l2TxHash: L2_TX,
        swapOutput: "USDC",
        swapEscrow: ESCROW,
        swapEscrowFactory: FACTORY,
        swapNonce: NONCE,
        swapRecoveryCommitment: COMMITMENT,
        swapRelayerTip: "5000000000000000000",
      }),
    )!
    expect(note).toMatch(/can't complete right now/)
    expect(note).toMatch(/recover it/)
  })
})

describe("releaseNote", () => {
  it("names the release's wait where the page has it: a countdown once landed, a typical wait before", () => {
    const sent = record({ phase: "awaiting_proven", l2TxHash: L2_TX, phaseEnteredAt: Date.now() })
    expect(releaseNote(sent, Date.now(), { seconds: 700, remaining: true })).toMatch(/12 min left/)
    expect(releaseNote(sent, Date.now(), { seconds: 1500, remaining: false })).toMatch(
      /usually in about 25 min/,
    )
    expect(releaseNote(sent)).not.toMatch(/min/)
  })

  it("says the release pays the swap escrow, not the recipient, on a swap cash-out", () => {
    const swap = { l2TxHash: L2_TX, swapOutput: "USDC" as const }
    expect(
      releaseNote(record({ phase: "awaiting_proven", phaseEnteredAt: Date.now(), ...swap })),
    ).toMatch(/swapped to USDC before they reach the recipient/)
    expect(releaseNote(delayed({ phase: "finalizing_l1", ...swap }))).toMatch(
      /send the Ethereum transaction.*swapped to USDC/,
    )
  })
})
