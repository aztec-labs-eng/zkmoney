import { describe, it, expect, vi, beforeEach } from "vitest"
import type { Address, Hash } from "viem"
import type { TxRaceRecord, WithdrawalRecord, WithdrawalStorage, WithdrawalTrackingService } from "@obsidion/front-core"
import {
  handleWithdrawRaceTerminal,
  replayTerminalRaceRecords,
} from "../../src/wallet/withdrawRaceHandlers"

const VALID_RECIPIENT = "0x1234567890abcdef1234567890abcdef12345678" as Address
const L2_HASH = ("0x" + "ab".repeat(32)) as Hash

const sampleWithdrawal = (overrides: Partial<WithdrawalRecord> = {}): WithdrawalRecord => ({
  localId: "wdraw_handler_1",
  l2TxHash: L2_HASH,
  recipient: VALID_RECIPIENT,
  recipientProvenance: "saved-recipient",
  amount: "1.0",
  tokenSymbol: "BOLD",
  phase: "l2_mined",
  startTime: 1_700_000_000_000,
  ...overrides,
})

const makeStorageStub = (record: WithdrawalRecord | null) => {
  const calls = {
    cancelByLocalId: vi.fn(async (_id: string, _reason: string) => sampleWithdrawal()),
    patch: vi.fn(async (_id: string, _patch: object) => sampleWithdrawal()),
    load: vi.fn(async () => undefined),
  }
  const stub = {
    load: calls.load,
    getByL2TxHash: vi.fn((_hash: string) => record),
    cancelByLocalId: calls.cancelByLocalId,
    patch: calls.patch,
  } as unknown as WithdrawalStorage
  return { stub, calls }
}

const makeTrackerStub = () => {
  const calls = {
    watch: vi.fn(async (_record: WithdrawalRecord) => undefined),
  }
  const stub = { watch: calls.watch } as unknown as WithdrawalTrackingService
  return { stub, calls }
}

const makeRaceRecord = (overrides: Partial<TxRaceRecord> = {}): TxRaceRecord =>
  ({
    originalTxHash: L2_HASH,
    replacementTxHash: ("0x" + "cd".repeat(32)) as Hash,
    kind: "cancel",
    feeMultiplier: 2.5,
    status: "racing",
    submittedAt: Date.now(),
    deadlineAt: Date.now() + 60_000,
    ...overrides,
  } as TxRaceRecord)

describe("withdrawRaceHandlers — handleWithdrawRaceTerminal", () => {
  beforeEach(() => {
    vi.restoreAllMocks()
  })

  it("no-ops when l2TxHash doesn't match a known withdrawal row", async () => {
    const { stub: storage, calls: storageCalls } = makeStorageStub(null)
    const { stub: tracker, calls: trackerCalls } = makeTrackerStub()

    await handleWithdrawRaceTerminal(
      {
        originalTxHash: ("0x" + "ee".repeat(32)) as Hash,
        record: makeRaceRecord({ terminalState: "mined-as-replacement" }),
      },
      { storage, tracker },
    )

    expect(storageCalls.cancelByLocalId).not.toHaveBeenCalled()
    expect(storageCalls.patch).not.toHaveBeenCalled()
    expect(trackerCalls.watch).not.toHaveBeenCalled()
  })

  it("mined-as-replacement → calls cancelByLocalId(localId, 'via-on-chain-race')", async () => {
    const withdrawal = sampleWithdrawal({ localId: "wdraw_replaced" })
    const { stub: storage, calls: storageCalls } = makeStorageStub(withdrawal)
    const { stub: tracker, calls: trackerCalls } = makeTrackerStub()

    await handleWithdrawRaceTerminal(
      {
        originalTxHash: L2_HASH,
        record: makeRaceRecord({ terminalState: "mined-as-replacement" }),
      },
      { storage, tracker },
    )

    expect(storageCalls.cancelByLocalId).toHaveBeenCalledWith(
      "wdraw_replaced",
      "via-on-chain-race",
    )
    expect(trackerCalls.watch).not.toHaveBeenCalled()
  })

  it("mined-as-original → calls tracker.watch(record), no storage write", async () => {
    const withdrawal = sampleWithdrawal({ localId: "wdraw_original" })
    const { stub: storage, calls: storageCalls } = makeStorageStub(withdrawal)
    const { stub: tracker, calls: trackerCalls } = makeTrackerStub()

    await handleWithdrawRaceTerminal(
      {
        originalTxHash: L2_HASH,
        record: makeRaceRecord({ terminalState: "mined-as-original" }),
      },
      { storage, tracker },
    )

    expect(trackerCalls.watch).toHaveBeenCalledWith(withdrawal)
    expect(storageCalls.cancelByLocalId).not.toHaveBeenCalled()
    expect(storageCalls.patch).not.toHaveBeenCalled()
  })

  it("already-mined-skip → calls tracker.watch(record), same shape as mined-as-original", async () => {
    const withdrawal = sampleWithdrawal({ localId: "wdraw_already" })
    const { stub: storage, calls: storageCalls } = makeStorageStub(withdrawal)
    const { stub: tracker, calls: trackerCalls } = makeTrackerStub()

    await handleWithdrawRaceTerminal(
      {
        originalTxHash: L2_HASH,
        record: makeRaceRecord({ terminalState: "already-mined-skip" }),
      },
      { storage, tracker },
    )

    expect(trackerCalls.watch).toHaveBeenCalledWith(withdrawal)
    expect(storageCalls.cancelByLocalId).not.toHaveBeenCalled()
  })

  it("both-failed → patches phase=failed with descriptive error, no tracker.watch", async () => {
    const withdrawal = sampleWithdrawal({ localId: "wdraw_both_failed" })
    const { stub: storage, calls: storageCalls } = makeStorageStub(withdrawal)
    const { stub: tracker, calls: trackerCalls } = makeTrackerStub()

    await handleWithdrawRaceTerminal(
      {
        originalTxHash: L2_HASH,
        record: makeRaceRecord({ terminalState: "both-failed" }),
      },
      { storage, tracker },
    )

    expect(storageCalls.patch).toHaveBeenCalledWith(
      "wdraw_both_failed",
      expect.objectContaining({
        phase: "failed",
        error: expect.stringMatching(/Cancellation failed/),
      }),
    )
    expect(trackerCalls.watch).not.toHaveBeenCalled()
  })

  it("both-failed threads the record's reorgEpoch so a post-demote patch isn't fenced", async () => {
    const withdrawal = sampleWithdrawal({ localId: "wdraw_demoted", reorgEpoch: 1 })
    const { stub: storage, calls: storageCalls } = makeStorageStub(withdrawal)
    const { stub: tracker } = makeTrackerStub()

    await handleWithdrawRaceTerminal(
      {
        originalTxHash: L2_HASH,
        record: makeRaceRecord({ terminalState: "both-failed" }),
      },
      { storage, tracker },
    )

    expect(storageCalls.patch).toHaveBeenCalledWith(
      "wdraw_demoted",
      expect.objectContaining({ phase: "failed", reorgEpoch: 1 }),
    )
  })

  it("submit-error → no-op (replacement never reached mempool, original still tracked elsewhere)", async () => {
    const withdrawal = sampleWithdrawal({ localId: "wdraw_submit_err" })
    const { stub: storage, calls: storageCalls } = makeStorageStub(withdrawal)
    const { stub: tracker, calls: trackerCalls } = makeTrackerStub()

    await handleWithdrawRaceTerminal(
      {
        originalTxHash: L2_HASH,
        record: makeRaceRecord({ terminalState: "submit-error" }),
      },
      { storage, tracker },
    )

    expect(storageCalls.cancelByLocalId).not.toHaveBeenCalled()
    expect(storageCalls.patch).not.toHaveBeenCalled()
    expect(trackerCalls.watch).not.toHaveBeenCalled()
  })

  it("no-op when terminalState is undefined (race not yet terminal)", async () => {
    const withdrawal = sampleWithdrawal({ localId: "wdraw_in_flight" })
    const { stub: storage, calls: storageCalls } = makeStorageStub(withdrawal)
    const { stub: tracker, calls: trackerCalls } = makeTrackerStub()

    await handleWithdrawRaceTerminal(
      {
        originalTxHash: L2_HASH,
        record: makeRaceRecord({ terminalState: undefined }),
      },
      { storage, tracker },
    )

    expect(storageCalls.cancelByLocalId).not.toHaveBeenCalled()
    expect(storageCalls.patch).not.toHaveBeenCalled()
    expect(trackerCalls.watch).not.toHaveBeenCalled()
  })
})

describe("withdrawRaceHandlers — replayTerminalRaceRecords", () => {
  beforeEach(() => {
    vi.restoreAllMocks()
  })

  it("dispatches each terminal record through handleWithdrawRaceTerminal in order", async () => {
    const withdrawal = sampleWithdrawal({ localId: "wdraw_replay" })
    const { stub: storage, calls: storageCalls } = makeStorageStub(withdrawal)
    const { stub: tracker, calls: trackerCalls } = makeTrackerStub()

    const records: TxRaceRecord[] = [
      makeRaceRecord({ terminalState: "mined-as-replacement" }),
      makeRaceRecord({ terminalState: "already-mined-skip" }),
    ]

    await replayTerminalRaceRecords(records, { storage, tracker })

    expect(storageCalls.cancelByLocalId).toHaveBeenCalledTimes(1)
    expect(trackerCalls.watch).toHaveBeenCalledTimes(1)
  })

  it("respects cancelled() and aborts mid-replay", async () => {
    const withdrawal = sampleWithdrawal({ localId: "wdraw_replay_cancel" })
    const { stub: storage, calls: storageCalls } = makeStorageStub(withdrawal)
    const { stub: tracker, calls: trackerCalls } = makeTrackerStub()

    const records: TxRaceRecord[] = [
      makeRaceRecord({ terminalState: "mined-as-replacement" }),
      makeRaceRecord({ terminalState: "mined-as-original" }),
    ]
    let cancelled = false
    // Cancel after the first record's handler resolves.
    storageCalls.cancelByLocalId.mockImplementationOnce(async () => {
      cancelled = true
      return sampleWithdrawal()
    })

    await replayTerminalRaceRecords(records, { storage, tracker }, () => cancelled)

    // First record dispatched (cancelByLocalId called); second skipped.
    expect(storageCalls.cancelByLocalId).toHaveBeenCalledTimes(1)
    expect(trackerCalls.watch).not.toHaveBeenCalled()
  })

  it("swallows handler exceptions and continues to next record", async () => {
    const withdrawal = sampleWithdrawal({ localId: "wdraw_replay_throws" })
    const { stub: storage, calls: storageCalls } = makeStorageStub(withdrawal)
    const { stub: tracker, calls: trackerCalls } = makeTrackerStub()

    // Force replay's OUTER catch to run.
    // `cancelByLocalId` rejection is caught inside `handleWithdrawRaceTerminal`,
    // so the replay-level catch isn't exercised. Make `getByL2TxHash` throw —
    // it sits between the inner load try/catch and the switch's per-branch
    // try/catch, so its throw propagates out of `handleWithdrawRaceTerminal`
    // and into the replay's outer catch.
    ;(storage.getByL2TxHash as ReturnType<typeof vi.fn>).mockImplementationOnce(
      () => {
        throw new Error("getByL2TxHash exploded")
      },
    )

    const records: TxRaceRecord[] = [
      makeRaceRecord({ terminalState: "mined-as-replacement" }),
      makeRaceRecord({ terminalState: "mined-as-original" }),
    ]

    await replayTerminalRaceRecords(records, { storage, tracker })

    // Despite the first throwing through to replay's catch, the second was
    // still dispatched.
    expect(trackerCalls.watch).toHaveBeenCalledTimes(1)
    expect(storageCalls.cancelByLocalId).not.toHaveBeenCalled()
  })
})
