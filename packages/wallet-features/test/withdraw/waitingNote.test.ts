/**
 * The withdrawal detail's waiting note: which wait each phase names, and where it names none. Each
 * record's facts come from front-core's `withdrawalWait`, as the fronts read them, and the
 * assertions pin which note each wait gets through the copy that owns it.
 */
import { describe, expect, it } from "vitest"
import type { Address, Hex } from "viem"
import {
  withdrawalWait,
  type WithdrawalRecord,
  type WithdrawalReleaseEta,
} from "@obsidion/front-core/headless"
import { bridgeRefundEscrowAddress, predictSwapEscrow } from "@obsidion/sdk"
import chainsCopy from "../../src/chains.copy"
import { fmt } from "../../src/fmt"
import { unswappableCopy } from "../../src/withdraw/unswappableCopy"
import { releaseNote, waitingNote } from "../../src/withdraw/waitingNote"
import copy from "../../src/withdraw/waitingNote.copy"
import failureCopy from "../../src/errorCatalog.copy"

const HOUR = 60 * 60 * 1000
const L2_TX = `0x${"0a".repeat(32)}` as Hex
const FINALIZE_TX = `0x${"0b".repeat(32)}` as Hex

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

const note = (withdrawal: WithdrawalRecord) =>
  waitingNote(withdrawal, withdrawalWait(withdrawal, Date.now()))
const release = (withdrawal: WithdrawalRecord, eta?: WithdrawalReleaseEta) =>
  releaseNote(withdrawal, withdrawalWait(withdrawal, Date.now()), eta)

describe("waitingNote", () => {
  it("names the proof before the burn has a hash, and the unmined Aztec transaction after", () => {
    expect(note(record({ phase: "submitting" }))).toBe(copy.proving)
    expect(note(record({ phase: "submitting", l2TxHash: L2_TX }))).toBe(copy.submitting)
  })

  it("says the withdrawal is being released to Ethereum on both phases before Ethereum accepts it", () => {
    const mined = note(record({ phase: "l2_mined", l2TxHash: L2_TX }))
    // Both wait on the same thing, so they say the same thing.
    expect(note(record({ phase: "awaiting_proven", l2TxHash: L2_TX }))).toBe(mined)
    expect(mined).toBe(fmt(copy.releasing, { chain: chainsCopy.ethereum }))
  })

  it("names the relayer's single release transaction once Ethereum accepts the withdrawal", () => {
    // Nothing to offer yet: the wait is still within normal.
    expect(note(record({ phase: "finalizing_l1", l2TxHash: L2_TX }))).toBe(copy.awaitingRelayer)
  })

  const executor = `0x${"e5".repeat(20)}` as Address
  it.each<[string, Partial<WithdrawalRecord>]>([
    ["a withdrawal", {}],
    [
      "a withdrawal on the multi-step executor",
      {
        swapOutput: "ETH",
        executorSwap: { executor, nonce: NONCE, minOut: "1", wethAdapter: executor },
      },
    ],
    [
      "a USDC payout on the multi-step executor",
      { stablecoinPayout: { executor, output: "USDC", nonce: NONCE, minOut: "1" } },
    ],
  ])("offers the manual send on %s only where it is delayed enough to allow it", (_, fields) => {
    const late = note(delayed({ phase: "finalizing_l1", l2TxHash: L2_TX, ...fields }))
    expect(late).toContain(copy.awaitingRelayer)
    expect(late).toContain(copy.sendItYourself)
  })

  it("names the user's own finalization once one is in flight, delayed or not", () => {
    // A submitted release is what is waited on; no relayer, and no second send to offer.
    const sent = { phase: "finalizing_l1", l2TxHash: L2_TX, finalizeTxHash: FINALIZE_TX } as const
    expect(note(delayed(sent))).toBe(copy.awaitingOwnFinalization)
    expect(note(record(sent))).toBe(copy.awaitingOwnFinalization)
  })

  it("names the swap leg on a swap withdrawal's waiting notes", () => {
    const leg = fmt(copy.swapLeg, { output: "ETH" })
    expect(
      note(record({ phase: "awaiting_proven", l2TxHash: L2_TX, swapOutput: "ETH" })),
    ).toContain(leg)
    expect(note(record({ phase: "finalizing_l1", l2TxHash: L2_TX, swapOutput: "ETH" }))).toContain(
      leg,
    )
  })

  it("explains nothing about a released withdrawal", () => {
    expect(note(record({ phase: "done", l2TxHash: L2_TX, endTime: Date.now() }))).toBeUndefined()
  })

  it("hands a failed withdrawal its failure's words, and stays silent without one", () => {
    expect(note(record({ phase: "failed", failure: { code: "withdrawal.interrupted" } }))).toBe(
      failureCopy["withdrawal.interrupted"],
    )
    expect(note(record({ phase: "failed" }))).toBeUndefined()
  })

  describe("the swap leg", () => {
    const swap = (patch: Partial<WithdrawalRecord>): WithdrawalRecord =>
      record({
        l2TxHash: L2_TX,
        swapOutput: "USDC",
        swapEscrow: ESCROW,
        swapEscrowFactory: FACTORY,
        swapNonce: NONCE,
        swapRecoveryCommitment: COMMITMENT,
        swapRelayerTip: "5000000000000000000",
        ...patch,
      })

    it("swapping waits on a relayer, and offers the self-run once it has waited long enough", () => {
      expect(note(swap({ phase: "swapping", phaseEnteredAt: Date.now() }))).toBe(copy.awaitingSwap)
      const stale = note(swap({ phase: "swapping", phaseEnteredAt: Date.now() - HOUR }))
      expect(stale).toContain(copy.awaitingSwap)
      expect(stale).toContain(copy.runItYourself)
    })

    it("a swap of the user's own in flight waits on that transaction", () => {
      expect(note(swap({ phase: "swapping", swapExecuteTxHash: FINALIZE_TX }))).toBe(
        copy.awaitingOwnSwap,
      )
    })

    it("recoverable names the swap's own escrow, with the leg its recovery needs", () => {
      const stuck = swap({ phase: "recoverable" })
      expect(note(stuck)).toBe(unswappableCopy(stuck, { bridgeRefund: false, recoverable: true }))
    })

    it("recoverable on an executor's refunded bridge-out offers the refunded token, not the DAI", () => {
      const refundEscrow = { factory: FACTORY, recoveryCommitment: COMMITMENT }
      const refunded = record({
        phase: "recoverable",
        l2TxHash: L2_TX,
        swapOutput: "USDC",
        bridgeOut: {
          provider: "across",
          chainId: 8453,
          chainName: "Base",
          minReceived: "209000000",
          acrossFee: "500000",
          nonce: NONCE,
          relayerTip: "1",
          executor: FACTORY,
          refundTo: bridgeRefundEscrowAddress(refundEscrow),
          refundEscrow,
          refunded: true,
        },
      })
      expect(note(refunded)).toContain("USDC")
      expect(note(refunded)).not.toContain("DAI")
    })
  })
})

describe("releaseNote", () => {
  it("promises the release only once sent, and says so when it runs late", () => {
    expect(release(record({ phase: "submitting", l2TxHash: undefined }))).toBeUndefined()
    const fresh = record({ phase: "awaiting_proven", l2TxHash: L2_TX, phaseEnteredAt: Date.now() })
    expect(release(fresh)).toBe(copy.releasesOnItsOwn)
    const late = record({
      phase: "awaiting_proven",
      l2TxHash: L2_TX,
      phaseEnteredAt: Date.now() - 24 * HOUR,
    })
    expect(release(late)).toBe(copy.releaseDelayed)
    expect(release(record({ phase: "done", l2TxHash: L2_TX }))).toBeUndefined()
  })

  it("names the release's wait where the page has it: a countdown once landed, a typical wait before", () => {
    const sent = record({ phase: "awaiting_proven", l2TxHash: L2_TX, phaseEnteredAt: Date.now() })
    expect(release(sent, { seconds: 700, remaining: true })).toBe(
      fmt(copy.releasesLeft, { about: "about 12 min" }),
    )
    expect(release(sent, { seconds: 1500, remaining: false })).toBe(
      fmt(copy.releasesUsually, { about: "about 25 min" }),
    )
  })

  it("says the release pays the swap escrow, not the recipient, on a swap cash-out", () => {
    const swap = { l2TxHash: L2_TX, swapOutput: "USDC" as const }
    const leg = fmt(copy.swapLeg, { output: "USDC" })
    const fresh = release(record({ phase: "awaiting_proven", phaseEnteredAt: Date.now(), ...swap }))
    expect(fresh).toContain(copy.releasesOnItsOwn)
    expect(fresh).toContain(leg)
    const late = release(delayed({ phase: "finalizing_l1", ...swap }))
    expect(late).toContain(copy.releaseItYourself)
    expect(late).toContain(leg)
  })

  it("offers a late release on the multi-step executor to the visitor", () => {
    const executor = `0x${"e5".repeat(20)}` as Address
    const late = release(
      delayed({
        phase: "finalizing_l1",
        l2TxHash: L2_TX,
        swapOutput: "ETH",
        executorSwap: { executor, nonce: NONCE, minOut: "1", wethAdapter: executor },
      }),
    )
    expect(late).toContain(copy.releaseItYourself)
  })
})
