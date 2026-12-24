import { TxStatus } from "@aztec-labs/stdlib/tx"
import { describe, expect, it, vi } from "vitest"
import {
  fundRotation,
  moveRotation,
  publishRotation,
  rerootRotation,
  resumeRotation,
  retryMove,
  signRotation,
  txOutcome,
  watchRotation,
} from "../../../src/core/rotation/backupRotationFlow"
import { moveDeclined } from "../../../src/engine/backup/rotationTransition"
import {
  OWNER,
  PLAN,
  rotationRecord,
  SIPA,
  signedRecord,
  word,
} from "../../__test-helpers__/backupRotation"
import { DAI, harness, prepared, receipt } from "./rotationFlowHarness"

describe("txOutcome", () => {
  const AFTER_EXPIRY = 11
  const node = (r: ReturnType<typeof receipt> | Error, finalizedAt = 0) => ({
    getTxReceipt: async () => {
      if (r instanceof Error) throw r
      return r
    },
    finalizedTimestampMs: async () => finalizedAt,
  })

  it.each([TxStatus.PROPOSED, TxStatus.CHECKPOINTED, TxStatus.PROVEN])(
    "%s with success is included, with its block kept",
    async (status) => {
      expect(await txOutcome(node(receipt(status)), "0x1", 10, AFTER_EXPIRY)).toEqual({
        kind: "included",
        blockNumber: 9,
        blockHash: "0xb9",
        effect: "success",
        checkpointed: status !== TxStatus.PROPOSED,
      })
    },
  )

  it("finalized is mined, or reverted", async () => {
    expect(await txOutcome(node(receipt(TxStatus.FINALIZED)), "0x1", 10, AFTER_EXPIRY)).toEqual({
      kind: "mined",
    })
    expect(
      await txOutcome(node(receipt(TxStatus.FINALIZED, true)), "0x1", 10, AFTER_EXPIRY),
    ).toEqual({
      kind: "reverted",
    })
  })

  it("reverted at a reorgable tier is included with the effect, authorizing nothing", async () => {
    expect(
      await txOutcome(node(receipt(TxStatus.PROVEN, true)), "0x1", 10, AFTER_EXPIRY),
    ).toMatchObject({
      kind: "included",
      effect: "reverted",
    })
  })

  it("pending stays pending", async () => {
    expect(await txOutcome(node(receipt(TxStatus.PENDING)), "0x1", 10, AFTER_EXPIRY)).toEqual({
      kind: "pending",
    })
  })

  it("a missing transaction with no expiry known stays pending", async () => {
    expect(
      await txOutcome(node(receipt(TxStatus.DROPPED), 11), "0x1", undefined, AFTER_EXPIRY),
    ).toEqual({
      kind: "pending",
    })
  })

  it("dropped is pending until the finalized tip passes the expiry, then dead", async () => {
    expect(await txOutcome(node(receipt(TxStatus.DROPPED), 10), "0x1", 10, AFTER_EXPIRY)).toEqual({
      kind: "pending",
    })
    expect(await txOutcome(node(receipt(TxStatus.DROPPED), 11), "0x1", 10, AFTER_EXPIRY)).toEqual({
      kind: "dead",
    })
  })

  it("a missing transaction stays pending while the wallet's clock is before the expiry, whatever the tip says", async () => {
    expect(await txOutcome(node(receipt(TxStatus.DROPPED), 11), "0x1", 10, 9)).toEqual({
      kind: "pending",
    })
    expect(await txOutcome(node(receipt(TxStatus.DROPPED), 11), "0x1", 10, 11)).toEqual({
      kind: "dead",
    })
  })

  it("reads a missing transaction again once the tip passed its expiry, so an inclusion between the reads counts", async () => {
    const receipts = [receipt(TxStatus.DROPPED), receipt(TxStatus.FINALIZED)]
    const racing = {
      getTxReceipt: async () => receipts.shift()!,
      finalizedTimestampMs: async () => 11,
    }
    expect(await txOutcome(racing, "0x1", 10, AFTER_EXPIRY)).toEqual({ kind: "mined" })
    expect(receipts).toHaveLength(0)
  })

  it("a read that fails is unknown", async () => {
    expect(await txOutcome(node(new Error("down")), "0x1", 10, AFTER_EXPIRY)).toEqual({
      kind: "unknown",
    })
    const tipDown = {
      ...node(receipt(TxStatus.DROPPED)),
      finalizedTimestampMs: async () => Promise.reject(new Error("down")),
    }
    expect(await txOutcome(tipDown, "0x1", 10, AFTER_EXPIRY)).toEqual({ kind: "unknown" })
  })
})

describe("the happy path", () => {
  it("walks created → signed → published → funded → swept → rerooted → moved → done", async () => {
    const { deps, world, store, joined, statesOf, fundingsNow } = harness()
    await store.put(rotationRecord())
    const signed = await signRotation(deps, (await store.get(OWNER))!, {
      prepared,
      plan: PLAN,
      fromBlock: 50,
    })
    expect(signed.phase).toBe("signed")
    expect(signed.rotation?.signature).toBe("0x26")
    expect(signed.fromBlock).toBe(50)

    const published = (await publishRotation(deps, signed)).record
    expect(published.phase).toBe("published")
    expect(deps.publish).toHaveBeenCalledTimes(1)
    expect(published.publish).toEqual({ count: 0, history: [] })

    const funded = (await fundRotation(deps, published)).record
    expect(funded.phase).toBe("funded")
    expect(funded.fundings).toHaveLength(1)
    expect((await fundingsNow(funded.fundings))[0]).toMatchObject({
      attemptId: "attempt-1",
      txHash: word(0x101),
      expiresAtMs: 5000,
      state: "pending",
    })
    expect(deps.tracker.stamp).toHaveBeenCalledWith("wdraw_backup_attempt-1", word(0x101), {
      expiresAtMs: 5000,
    })

    expect(await watchRotation(deps, funded)).toEqual({ record: funded, wait: "sweep" })
    world.receipts.set(word(0x101), receipt(TxStatus.FINALIZED))
    world.rows.set("wdraw_backup_attempt-1", {
      phase: "done",
      l2TxHash: word(0x101),
      withdrawalId: word(0x77),
      startTime: 5,
      recipient: SIPA,
    })
    world.sweep = { index: "3", blockNumber: 60, blockHash: word(0x60), credited: 1400n }
    const swept = (await watchRotation(deps, funded)).record
    expect(swept.phase).toBe("swept")
    expect(swept.sweep).toEqual({
      index: "3",
      blockNumber: 60,
      blockHash: word(0x60),
      credited: "1400",
    })
    expect(swept.fundings[0]?.outcome).toBe("swept")

    const rerooted = await rerootRotation(deps, swept)
    expect(rerooted.phase).toBe("rerooted")
    expect(rerooted.reroot).toEqual({
      switched: true,
      rebound: true,
      oneKeyBalances: [{ token: "tok", amount: `${3n * DAI}` }],
    })

    const first = await moveRotation(deps, rerooted)
    expect(first.wait).toBe("chunk")
    expect(deps.move.send).toHaveBeenCalledWith(
      { token: "tok", amount: `${2n * DAI}` },
      expect.objectContaining({ prompt: true, signal: undefined }),
    )
    expect(first.record.move?.runs[0]).toMatchObject({ m: 2, depositBound: false })
    expect(await joined(first.record.move!.runs[0]!.chunks[0]!)).toMatchObject({
      state: "submitted",
      txHash: word(0x102),
    })

    world.receipts.set(word(0x102), receipt(TxStatus.PROPOSED))
    world.shape = { notes: [DAI], depositTotal: 0n, balance: DAI }
    const second = await moveRotation(deps, first.record)
    expect(await statesOf(second.record.move!.runs[0]!.chunks)).toEqual(["included", "submitted"])
    world.receipts.set(word(0x103), receipt(TxStatus.PROPOSED))
    world.shape = { notes: [], depositTotal: 0n, balance: 0n }
    const moved = await moveRotation(deps, second.record)
    expect(moved.record.phase).toBe("moved")
    expect(await statesOf(moved.record.move!.runs[0]!.chunks)).toEqual(["included", "included"])

    world.receipts.set(word(0x102), receipt(TxStatus.CHECKPOINTED))
    world.receipts.set(word(0x103), receipt(TxStatus.PROVEN))
    const done = (await moveRotation(deps, moved.record)).record
    expect(done.phase).toBe("done")
    expect(done.rotation?.signature).toBeUndefined()
    expect(done.backup.envelopeHex).toBeUndefined()
    // The salt stays while the sweep is re-read; the settled block is already past the bound.
    expect(done.rotation?.sharedSecretSalt).toBe(word(9))
    expect(done.rotation?.sipa).toBe(SIPA)
    const settled = (await resumeRotation(deps, done)).record
    expect(settled.sweep?.recheck).toBe("deep")
    expect(settled.rotation?.sharedSecretSalt).toBeUndefined()
  })

  it("signs nothing over a record already signed, leaving it as it was", async () => {
    const { deps, store } = harness()
    await store.put(signedRecord("signed"))
    const record = (await store.get(OWNER))!
    await expect(
      signRotation(deps, record, { prepared, plan: PLAN, fromBlock: 50 }),
    ).rejects.toMatchObject({ code: "backupPasskey.recordMoved" })
    expect(deps.sign).not.toHaveBeenCalled()
    expect(await store.get(OWNER)).toEqual(record)
  })

  it("resume at each phase runs exactly the next step", async () => {
    const { deps, world, store } = harness()
    await store.put(signedRecord("signed"))
    expect((await resumeRotation(deps, (await store.get(OWNER))!)).record.phase).toBe("published")
    expect(deps.verify).toHaveBeenCalledTimes(1)
    expect(await resumeRotation(deps, (await store.get(OWNER))!)).toMatchObject({ wait: "funding" })
    expect(deps.fund).not.toHaveBeenCalled()
    await fundRotation(deps, (await store.get(OWNER))!)
    expect(await resumeRotation(deps, (await store.get(OWNER))!)).toMatchObject({ wait: "sweep" })
    world.sweep = { index: "3", blockNumber: 60, blockHash: word(0x60), credited: 1400n }
    const swept = await resumeRotation(deps, (await store.get(OWNER))!)
    expect(swept.record.phase).toBe("rerooted")
    expect(deps.reroot).toHaveBeenCalledTimes(1)
    const asking = await resumeRotation(deps, swept.record)
    expect(asking.wait).toBe("approval")
    expect(deps.move.send).not.toHaveBeenCalled()
    const moving = await resumeRotation(deps, asking.record, { prompt: true })
    expect(moving.wait).toBe("chunk")
    expect(deps.move.send).toHaveBeenCalledTimes(1)
  })

  it("stops before a chunk's send once the screen the tap came from has closed", async () => {
    const { deps, store, failing, statesOf } = harness()
    const send = deps.move.send as ReturnType<typeof vi.fn>
    const closed = new AbortController()
    closed.abort()
    await store.put(signedRecord("rerooted"))
    const approved = await resumeRotation(deps, (await store.get(OWNER))!, {
      prompt: true,
      signal: closed.signal,
    })
    expect(approved.wait).toBe("approval")
    expect(send).not.toHaveBeenCalled()

    send.mockImplementationOnce(failing(new DOMException("closed", "NotAllowedError")))
    const declined = await resumeRotation(deps, approved.record, { prompt: true })
    expect(declined.wait).toBe("declined")
    const retried = await retryMove(deps, declined.record, { signal: closed.signal })
    expect(retried.wait).toBe("approval")
    expect(moveDeclined(retried.record)).toBe(false)
    expect(await statesOf(retried.record.move!.runs[0]!.chunks)).toEqual(["planned", "planned"])
    expect(send).toHaveBeenCalledTimes(1)
  })

  it("puts a chunk back to wait for a tap when its screen closes before the prompt opens", async () => {
    const { deps, store, asSend, statesOf } = harness()
    const send = deps.move.send as ReturnType<typeof vi.fn>
    const planned = ["planned", "planned"]
    // The screen closes while the send prepares; the key then refuses to ask.
    const open = new AbortController()
    send.mockImplementationOnce(
      asSend(async (_t, _a, _h, signal) => {
        open.abort()
        signal?.throwIfAborted()
      }),
    )
    await store.put(signedRecord("rerooted"))
    const closed = await resumeRotation(deps, (await store.get(OWNER))!, {
      prompt: true,
      signal: open.signal,
    })
    expect(send.mock.calls[0]![1].signal).toBe(open.signal)
    expect(closed.wait).toBe("approval")
    expect(moveDeclined(closed.record)).toBe(false)
    expect(await statesOf(closed.record.move!.runs[0]!.chunks)).toEqual(planned)

    // Any other failure still throws, closed screen or not.
    const later = new AbortController()
    const nodeDown = new Error("node down")
    send.mockImplementationOnce(
      asSend(async () => {
        later.abort()
        throw nodeDown
      }),
    )
    await expect(
      resumeRotation(deps, closed.record, { prompt: true, signal: later.signal }),
    ).rejects.toBe(nodeDown)

    const sent = await resumeRotation(deps, (await store.get(OWNER))!, { prompt: true })
    expect(sent.wait).toBe("chunk")
    expect(send).toHaveBeenCalledTimes(3)
  })

  it("a resume that lifts a route park stops before the move's send unless it may prompt", async () => {
    const { deps, store, statesOf } = harness()
    await store.put(
      signedRecord("attention", {
        attention: "route",
        suspended: "rerooted",
        sweep: { index: "3", blockHash: word(0x60), credited: "1400" },
      }),
    )
    const asking = await resumeRotation(deps, (await store.get(OWNER))!)
    expect(asking).toMatchObject({ wait: "approval", record: { phase: "rerooted" } })
    expect(deps.move.send).not.toHaveBeenCalled()
    expect(await statesOf(asking.record.move!.runs[0]!.chunks)).toEqual(["planned", "planned"])
    const sent = await resumeRotation(deps, asking.record, { prompt: true })
    expect(sent.wait).toBe("chunk")
    expect(deps.move.send).toHaveBeenCalledTimes(1)
  })
})
