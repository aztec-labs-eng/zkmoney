import { TxStatus } from "@aztec-labs/stdlib/tx"
import { describe, expect, it, vi } from "vitest"
import {
  moveRotation,
  rerootRotation,
  resumeRotation,
  retryMove,
  RotationFlowError,
} from "../../../src/core/rotation/backupRotationFlow"
import { moveProgress, type BackupRotationRecord } from "../../../src/engine/backup/backupRotations"
import { moveDeclined } from "../../../src/engine/backup/rotationTransition"
import { WalletError } from "../../../src/engine/errors"
import { OWNER, signedRecord, word } from "../../__test-helpers__/backupRotation"
import { DAI, harness, receipt } from "./rotationFlowHarness"

describe("the re-root", () => {
  it("keeps each checkpoint as it is written, so a failed re-root resumes past it", async () => {
    const { deps, store } = harness()
    const rebindFailed = new Error("rebind failed")
    ;(deps.reroot as ReturnType<typeof vi.fn>).mockImplementationOnce(async (_r, checkpoint) => {
      await checkpoint({ switched: true })
      throw rebindFailed
    })
    await store.put(signedRecord("swept"))
    await expect(rerootRotation(deps, (await store.get(OWNER))!)).rejects.toBe(rebindFailed)
    expect(await store.get(OWNER)).toMatchObject({
      phase: "swept",
      reroot: { switched: true, oneKeyBalances: [{ token: "tok", amount: `${3n * DAI}` }] },
    })
    const rerooted = await rerootRotation(deps, (await store.get(OWNER))!)
    expect(rerooted).toMatchObject({ phase: "rerooted", reroot: { switched: true, rebound: true } })
  })
})

describe("the move", () => {
  it("waits on a submitted chunk and plans nothing new", async () => {
    const { deps, store } = harness()
    await store.put(signedRecord("rerooted"))
    const first = await moveRotation(deps, (await store.get(OWNER))!)
    expect(first.wait).toBe("chunk")
    const again = await moveRotation(deps, first.record)
    expect(again.wait).toBe("chunk")
    expect(deps.move.send).toHaveBeenCalledTimes(1)
  })

  it("settles a chunk once an L1 checkpoint holds it, re-reading one the sequencer alone holds", async () => {
    const { deps, store, world, joined } = harness()
    await store.put(signedRecord("rerooted"))
    const first = await moveRotation(deps, (await store.get(OWNER))!)
    world.receipts.set(word(0x101), receipt(TxStatus.PROPOSED))
    const proposed = await moveRotation(deps, first.record)
    expect((await joined(proposed.record.move!.runs[0]!.chunks[0]!)).state).toBe("included")
    world.receipts.set(word(0x101), receipt(TxStatus.CHECKPOINTED))
    const settled = await moveRotation(deps, proposed.record)
    expect((await joined(settled.record.move!.runs[0]!.chunks[0]!)).state).toBe("mined")
  })

  it("counts a chunk checkpointed once the sweep took its settled Operation before the move saw a block", async () => {
    const { deps, store, world, operations, joined } = harness()
    await store.put(signedRecord("rerooted"))
    const first = await moveRotation(deps, (await store.get(OWNER))!)
    world.receipts.set(word(0x101), receipt(TxStatus.PROPOSED))
    await operations.resolveSent(deps.node as never, world.clock.t)
    await operations.sweep(0, world.clock.t + 31 * 86_400_000)
    const swept = await joined(first.record.move!.runs[0]!.chunks[0]!)
    expect(swept.state).toBe("mined")
    expect(swept).not.toHaveProperty("txHash")
    const settled = await moveRotation(deps, first.record)
    expect(settled.record.move!.runs[0]!.chunks[0]).toMatchObject({ checkpointed: true })
  })

  it("judges an included chunk whose Operation the sweep took by its block, at or below the checkpointed tip", async () => {
    const { deps, store, world, operations, joined } = harness()
    await store.put(signedRecord("rerooted"))
    const first = await moveRotation(deps, (await store.get(OWNER))!)
    world.receipts.set(word(0x101), receipt(TxStatus.PROPOSED))
    const included = await moveRotation(deps, first.record)
    expect(await joined(included.record.move!.runs[0]!.chunks[0]!)).toMatchObject({
      state: "included",
      inclusion: { blockNumber: 9, blockHash: "0xb9" },
    })
    await operations.resolveSent(deps.node as never, world.clock.t)
    await operations.sweep(0, world.clock.t + 31 * 86_400_000)
    // A checkpoint holds block 9, but another block took its place.
    world.blocks.set(9, "0xc9")
    world.checkpointed = 9
    const moved = await moveRotation(deps, included.record)
    expect((await joined(moved.record.move!.runs[0]!.chunks[0]!)).state).toBe("included")
    // The saved block, which no checkpoint holds yet.
    world.blocks.set(9, "0xb9")
    world.checkpointed = 8
    const waiting = await moveRotation(deps, moved.record)
    expect((await joined(waiting.record.move!.runs[0]!.chunks[0]!)).state).toBe("included")
    world.checkpointed = 9
    const settled = await moveRotation(deps, waiting.record)
    expect(await joined(settled.record.move!.runs[0]!.chunks[0]!)).toMatchObject({
      state: "mined",
      checkpointed: true,
      inclusion: { blockNumber: 9, blockHash: "0xb9" },
    })
  })

  it("re-cuts and resends a dead chunk, never while the node still holds it", async () => {
    const { deps, store, world, joined } = harness()
    await store.put(signedRecord("rerooted"))
    const first = await moveRotation(deps, (await store.get(OWNER))!)
    expect((await joined(first.record.move!.runs[0]!.chunks[0]!)).txHash).toBe(word(0x101))
    world.receipts.delete(word(0x101))
    world.clock.t = 5001
    world.finalizedAt = 4999
    await moveRotation(deps, first.record)
    expect(deps.move.send).toHaveBeenCalledTimes(1)
    world.finalizedAt = 5001
    const resent = await moveRotation(deps, first.record)
    expect(deps.move.send).toHaveBeenCalledTimes(2)
    expect(await joined(resent.record.move!.runs[0]!.chunks[0]!)).toMatchObject({
      state: "submitted",
      txHash: word(0x102),
    })
    expect(resent.record.move?.runs[0]?.m).toBe(2)
  })

  it("waits on a saved chunk whose expiry is unknown until a receipt ends it, sending nothing new", async () => {
    const { deps, store, world, joined } = harness()
    await store.put(signedRecord("rerooted"))
    const first = (await moveRotation(deps, (await store.get(OWNER))!)).record
    const run = first.move!.runs[0]!
    const [sent, ...rest] = run.chunks
    const saved = {
      ...first,
      move: {
        ...first.move!,
        runs: [{ ...run, chunks: [{ ...sent!, expiresAtMs: undefined }, ...rest] }],
      },
    }
    await store.put(saved)
    world.receipts.delete(word(0x101))
    world.finalizedAt = 6000
    const waited = await moveRotation(deps, saved)
    expect(waited.wait).toBe("chunk")
    expect(await joined(waited.record.move!.runs[0]!.chunks[0]!)).toMatchObject({
      state: "submitted",
      txHash: word(0x101),
    })
    expect(deps.move.send).toHaveBeenCalledTimes(1)
    world.receipts.set(word(0x101), receipt(TxStatus.FINALIZED))
    const mined = await moveRotation(deps, waited.record)
    expect((await joined(mined.record.move!.runs[0]!.chunks[0]!)).state).toBe("mined")
  })

  it("marks a chunk mined that was still submitted, and demotes an included one that dropped", async () => {
    const { deps, store, world, joined, statesOf } = harness()
    await store.put(signedRecord("rerooted"))
    const first = await moveRotation(deps, (await store.get(OWNER))!)
    world.receipts.set(word(0x101), receipt(TxStatus.FINALIZED))
    world.shape = { notes: [DAI], depositTotal: 0n, balance: DAI }
    const second = await moveRotation(deps, first.record)
    expect(await statesOf(second.record.move!.runs[0]!.chunks)).toEqual(["mined", "submitted"])
    world.receipts.set(word(0x102), receipt(TxStatus.PROPOSED))
    world.shape = { notes: [], depositTotal: 0n, balance: 0n }
    const included = await moveRotation(deps, second.record)
    expect(included.record.phase).toBe("moved")
    expect(await joined(included.record.move!.runs[0]!.chunks[1]!)).toMatchObject({
      state: "included",
      inclusion: { blockNumber: 9 },
    })
    world.receipts.delete(word(0x102))
    const demoted = await moveRotation(deps, included.record)
    expect(demoted).toMatchObject({ wait: "chunk" })
    expect(await joined(demoted.record.move!.runs[0]!.chunks[1]!)).toMatchObject({
      state: "submitted",
      inclusion: undefined,
    })
    expect(deps.move.send).toHaveBeenCalledTimes(2)
  })

  it("keeps a chunk submitted while another move was still cutting", async () => {
    const { deps, store, world, joined } = harness()
    await store.put(signedRecord("rerooted"))
    const first = await moveRotation(deps, (await store.get(OWNER))!)
    world.receipts.delete(word(0x101))
    world.clock.t = 6000
    world.finalizedAt = 6000
    let release!: () => void
    const cutting = new Promise<void>((r) => (release = r))
    ;(deps.move.shape as ReturnType<typeof vi.fn>).mockImplementationOnce(async () => {
      await cutting
      return world.shape
    })
    const slow = moveRotation(deps, first.record)
    await new Promise((r) => setTimeout(r, 0))
    const fast = await moveRotation(deps, (await store.get(OWNER))!)
    expect(await joined(fast.record.move!.runs[0]!.chunks[0]!)).toMatchObject({
      state: "submitted",
      txHash: word(0x102),
    })
    release()
    await expect(slow).rejects.toMatchObject({ code: "phase" })
    expect(await joined((await store.get(OWNER))!.move!.runs[0]!.chunks[0]!)).toMatchObject({
      state: "submitted",
      txHash: word(0x102),
    })
    expect(deps.move.send).toHaveBeenCalledTimes(2)
  })

  it("sends a chunk once when two moves reach it together", async () => {
    const { deps, store, world, joined } = harness()
    await store.put(signedRecord("rerooted"))
    let release!: () => void
    const checking = new Promise<void>((r) => (release = r))
    ;(deps.move.usesLeft as ReturnType<typeof vi.fn>).mockImplementationOnce(async () => {
      await checking
      return true
    })
    const slow = moveRotation(deps, (await store.get(OWNER))!)
    await new Promise((r) => setTimeout(r, 0))
    const fast = await moveRotation(deps, (await store.get(OWNER))!)
    expect(await joined(fast.record.move!.runs[0]!.chunks[0]!)).toMatchObject({
      state: "submitted",
      txHash: word(0x101),
    })
    release()
    await expect(slow).rejects.toMatchObject({ code: "phase" })
    // Both moves reach the try, and the slow one loses the claim before its send: one send, one hash.
    expect(world.hashes).toBe(1)
    expect(await joined((await store.get(OWNER))!.move!.runs[0]!.chunks[0]!)).toMatchObject({
      state: "submitted",
      txHash: word(0x101),
    })
  })

  it("waits on a chunk another send holds, and releases a claim from an earlier life of the wallet", async () => {
    const { deps, store, world, joined, asSend } = harness()
    await store.put(signedRecord("rerooted"))
    let release!: () => void
    const proving = new Promise<void>((r) => (release = r))
    ;(deps.move.send as ReturnType<typeof vi.fn>).mockImplementationOnce(
      asSend(async (_t, _a, onTxHash) => {
        await proving
        world.receipts.set(word(0x101), receipt(TxStatus.PENDING))
        await onTxHash(word(0x101), { expiresAtMs: 5000 })
      }),
    )
    const slow = moveRotation(deps, (await store.get(OWNER))!)
    await new Promise((r) => setTimeout(r, 0))
    expect(await joined((await store.get(OWNER))!.move!.runs[0]!.chunks[0]!)).toMatchObject({
      state: "claimed",
      operationId: expect.any(String),
    })
    expect(await moveRotation(deps, (await store.get(OWNER))!)).toMatchObject({ wait: "chunk" })
    expect(deps.move.send).toHaveBeenCalledTimes(1)
    release()
    expect(await joined((await slow).record.move!.runs[0]!.chunks[0]!)).toMatchObject({
      state: "submitted",
      txHash: word(0x101),
    })
    const stale = (await store.get(OWNER))!
    const run = stale.move!.runs[0]!
    await store.put({
      ...stale,
      move: {
        runs: [
          {
            ...run,
            chunks: [{ token: "tok", amount: run.chunks[0]!.amount, operationId: "send-0" }],
          },
        ],
      },
    })
    const resent = await moveRotation(deps, (await store.get(OWNER))!)
    expect(await joined(resent.record.move!.runs[0]!.chunks[0]!)).toMatchObject({
      state: "submitted",
      txHash: word(0x101),
    })
    expect(deps.move.send).toHaveBeenCalledTimes(2)
  })

  it("keeps a claim while another move finalizes an earlier chunk, and lands its hash over that read", async () => {
    const { deps, store, world, statesOf, asSend, joined } = harness()
    await store.put(signedRecord("rerooted"))
    const first = await moveRotation(deps, (await store.get(OWNER))!)
    world.receipts.set(word(0x101), receipt(TxStatus.PROPOSED))
    let release!: () => void
    const proving = new Promise<void>((r) => (release = r))
    ;(deps.move.send as ReturnType<typeof vi.fn>).mockImplementationOnce(
      asSend(async (_t, _a, onTxHash) => {
        await proving
        world.receipts.set(word(0x102), receipt(TxStatus.PENDING))
        await onTxHash(word(0x102), { expiresAtMs: 5000 })
      }),
    )
    const slow = moveRotation(deps, first.record)
    await new Promise((r) => setTimeout(r, 0))
    expect(await statesOf((await store.get(OWNER))!.move!.runs[0]!.chunks)).toEqual([
      "included",
      "claimed",
    ])
    world.receipts.set(word(0x101), receipt(TxStatus.FINALIZED))
    expect(await moveRotation(deps, (await store.get(OWNER))!)).toMatchObject({ wait: "chunk" })
    expect(await statesOf((await store.get(OWNER))!.move!.runs[0]!.chunks)).toEqual([
      "mined",
      "claimed",
    ])
    release()
    expect(await Promise.all((await slow).record.move!.runs[0]!.chunks.map(joined))).toMatchObject([
      { state: "mined" },
      { state: "submitted", txHash: word(0x102) },
    ])
    expect(deps.move.send).toHaveBeenCalledTimes(2)
  })

  it("releases the claim when the send fails before its hash", async () => {
    const { deps, store, joined, failing } = harness()
    const proofFailed = new Error("proof failed")
    ;(deps.move.send as ReturnType<typeof vi.fn>).mockImplementationOnce(failing(proofFailed))
    await store.put(signedRecord("rerooted"))
    await expect(moveRotation(deps, (await store.get(OWNER))!)).rejects.toBe(proofFailed)
    expect(await joined((await store.get(OWNER))!.move!.runs[0]!.chunks[0]!)).toEqual({
      token: "tok",
      amount: expect.any(String),
      state: "planned",
    })
    const resent = await moveRotation(deps, (await store.get(OWNER))!)
    expect(await joined(resent.record.move!.runs[0]!.chunks[0]!)).toMatchObject({
      state: "submitted",
    })
    expect(deps.move.send).toHaveBeenCalledTimes(2)
  })

  it("waits for the user after a declined prompt, sending nothing until they try again", async () => {
    const { deps, store, joined, failing } = harness()
    const send = deps.move.send as ReturnType<typeof vi.fn>
    send.mockImplementationOnce(failing(new DOMException("closed", "NotAllowedError")))
    await store.put(signedRecord("rerooted"))
    const declined = await moveRotation(deps, (await store.get(OWNER))!)
    expect(declined.wait).toBe("declined")
    expect(moveDeclined(declined.record)).toBe(true)
    expect(await joined(declined.record.move!.runs[0]!.chunks[0]!)).toEqual({
      token: "tok",
      amount: expect.any(String),
      state: "planned",
    })
    const resumed = await resumeRotation(deps, declined.record)
    expect(resumed.wait).toBe("declined")
    expect(moveDeclined(resumed.record)).toBe(true)
    expect(send).toHaveBeenCalledTimes(1)
    const retried = await retryMove(deps, resumed.record)
    expect(retried.wait).toBe("chunk")
    expect(moveDeclined(retried.record)).toBe(false)
    expect(await joined(retried.record.move!.runs[0]!.chunks[0]!)).toMatchObject({
      state: "submitted",
    })
    expect(send).toHaveBeenCalledTimes(2)
    await expect(retryMove(deps, retried.record)).rejects.toThrow(RotationFlowError)
  })

  it("drops a decline once a re-cut leaves nothing to send", async () => {
    const { deps, store, world, failing } = harness()
    await store.put(signedRecord("rerooted"))
    const first = await moveRotation(deps, (await store.get(OWNER))!)
    world.receipts.set(word(0x101), receipt(TxStatus.PROPOSED))
    ;(deps.move.send as ReturnType<typeof vi.fn>).mockImplementationOnce(
      failing(new DOMException("closed", "NotAllowedError")),
    )
    const declined = await moveRotation(deps, first.record)
    expect(moveDeclined(declined.record)).toBe(true)
    world.shape = { notes: [], depositTotal: 0n, balance: 0n }
    const recut = await moveRotation(deps, declined.record)
    expect(recut).toMatchObject({ wait: "chunk", record: { phase: "moved" } })
    expect(recut.record.move?.runs[0]?.declined).toBeUndefined()
    expect(moveDeclined(recut.record)).toBe(false)
  })

  it("waits on an included chunk that reverted, moving nothing, and re-cuts it once checkpointed", async () => {
    const { deps, store, world, joined } = harness()
    await store.put(signedRecord("rerooted"))
    const first = await moveRotation(deps, (await store.get(OWNER))!)
    world.receipts.set(word(0x101), receipt(TxStatus.PROPOSED, true))
    const reverted = await moveRotation(deps, first.record)
    expect(reverted).toMatchObject({ wait: "chunk", record: { phase: "rerooted" } })
    expect(await joined(reverted.record.move!.runs[0]!.chunks[0]!)).toMatchObject({
      state: "included",
      effect: "reverted",
    })
    expect(moveProgress(reverted.record)?.included).toBe(0)
    expect(deps.move.send).toHaveBeenCalledTimes(1)
    world.receipts.set(word(0x101), receipt(TxStatus.CHECKPOINTED, true))
    const recut = await moveRotation(deps, reverted.record)
    expect(await joined(recut.record.move!.runs[0]!.chunks[0]!)).toMatchObject({
      state: "submitted",
      txHash: word(0x102),
    })
    expect(deps.move.send).toHaveBeenCalledTimes(2)
  })

  it("waits on a try that failed after its hash, re-cutting it only once its revert is checkpointed", async () => {
    const { deps, store, world, asSend, joined } = harness()
    ;(deps.move.send as ReturnType<typeof vi.fn>).mockImplementationOnce(
      asSend(async (_t, _a, onTxHash) => {
        await onTxHash(word(0x1ff), { expiresAtMs: 5000 })
        world.receipts.set(word(0x1ff), receipt(TxStatus.PROPOSED, true))
        throw new Error("reverted")
      }),
    )
    await store.put(signedRecord("rerooted"))
    await expect(moveRotation(deps, (await store.get(OWNER))!)).rejects.toThrow("reverted")
    const failed = (await store.get(OWNER))!
    expect(await joined(failed.move!.runs[0]!.chunks[0]!)).toMatchObject({
      state: "submitted",
      txHash: word(0x1ff),
    })
    const waiting = await moveRotation(deps, failed)
    expect(waiting.wait).toBe("chunk")
    expect(await joined(waiting.record.move!.runs[0]!.chunks[0]!)).toMatchObject({
      state: "included",
      effect: "reverted",
    })
    expect(deps.move.send).toHaveBeenCalledTimes(1)
    world.receipts.set(word(0x1ff), receipt(TxStatus.CHECKPOINTED, true))
    const recut = await moveRotation(deps, waiting.record)
    expect(await joined(recut.record.move!.runs[0]!.chunks[0]!)).toMatchObject({
      state: "submitted",
      txHash: word(0x101),
    })
    expect(deps.move.send).toHaveBeenCalledTimes(2)
  })

  it("revises the plan when the same total needs more chunks, keeping what was mined", async () => {
    const { deps, store, world, statesOf } = harness()
    await store.put(signedRecord("rerooted"))
    const first = await moveRotation(deps, (await store.get(OWNER))!)
    world.receipts.set(word(0x101), receipt(TxStatus.FINALIZED))
    world.shape = { notes: Array(20).fill(DAI / 20n), depositTotal: 0n, balance: DAI }
    const revised = await moveRotation(deps, first.record)
    const run = revised.record.move?.runs[0]
    expect(run?.m).toBe(3)
    expect(await statesOf(run!.chunks)).toEqual(["mined", "submitted", "planned"])
  })

  it("ends a run at its count and starts a new one for what arrives later, once the run is checkpointed", async () => {
    const { deps, store, world, joined, statesOf } = harness()
    world.shape = { notes: [DAI], depositTotal: 0n, balance: DAI }
    await store.put(signedRecord("rerooted"))
    const first = await moveRotation(deps, (await store.get(OWNER))!)
    world.receipts.set(word(0x101), receipt(TxStatus.PROPOSED))
    world.shape = { notes: [DAI], depositTotal: 0n, balance: DAI }
    const waiting = await moveRotation(deps, first.record)
    expect(waiting).toMatchObject({ wait: "chunk", record: { phase: "moved" } })
    expect(waiting.record.move?.runs).toHaveLength(1)
    world.receipts.set(word(0x101), receipt(TxStatus.CHECKPOINTED))
    const next = await moveRotation(deps, waiting.record)
    expect(next.record.move?.runs).toHaveLength(2)
    expect((await joined(next.record.move!.runs[0]!.chunks[0]!)).state).toBe("mined")
    expect(next.record.move?.runs[1]?.m).toBe(1)
    expect(await statesOf(next.record.move!.runs[1]!.chunks)).toEqual(["submitted"])
  })

  it("re-cuts a dead chunk on its own token", async () => {
    const { deps, store, world, joined } = harness()
    ;(deps.move.tokens as ReturnType<typeof vi.fn>).mockResolvedValue(["tok", "tok2"])
    world.shape = { notes: [DAI], depositTotal: 0n, balance: DAI }
    await store.put(signedRecord("rerooted"))
    const first = await moveRotation(deps, (await store.get(OWNER))!)
    expect(first.record.move?.runs[0]?.chunks.map((c) => c.token)).toEqual(["tok", "tok2"])
    world.receipts.set(word(0x101), receipt(TxStatus.FINALIZED))
    const second = await moveRotation(deps, first.record)
    expect(deps.move.send).toHaveBeenLastCalledWith(
      { token: "tok2", amount: `${DAI}` },
      expect.objectContaining({ signal: undefined }),
    )
    world.receipts.delete(word(0x102))
    world.finalizedAt = 5001
    const resent = await moveRotation(deps, second.record)
    expect(await joined(resent.record.move!.runs[0]!.chunks[1]!)).toMatchObject({
      token: "tok2",
      state: "submitted",
    })
    expect(deps.move.send).toHaveBeenLastCalledWith(
      { token: "tok2", amount: `${DAI}` },
      expect.objectContaining({ signal: undefined }),
    )
    expect(deps.move.shape).toHaveBeenLastCalledWith("tok2")
  })

  /** Main Account's token and Savings' shares, each under its own portal's cap. */
  const twoTokens = (deps: ReturnType<typeof harness>["deps"], shapes: Record<string, bigint>) => {
    const caps: Record<string, bigint> = { main: 2n * DAI, savings: 4n * DAI }
    ;(deps.move.tokens as ReturnType<typeof vi.fn>).mockResolvedValue(["main", "savings"])
    ;(deps.move.cap as ReturnType<typeof vi.fn>).mockImplementation(async (t: string) => caps[t])
    ;(deps.move.shape as ReturnType<typeof vi.fn>).mockImplementation(async (t: string) => ({
      notes: shapes[t]! > 0n ? [shapes[t]] : [],
      depositTotal: 0n,
      balance: shapes[t],
    }))
  }
  const planned = (record: BackupRotationRecord) =>
    record.move?.runs[0]?.chunks.map((c) => [c.token, BigInt(c.amount)])

  it("moves Main Account's balance and the Savings shares, each cut to its own cap", async () => {
    const { deps, store } = harness()
    twoTokens(deps, { main: 3n * DAI, savings: 5n * DAI })
    await store.put(signedRecord("rerooted"))
    const { record } = await moveRotation(deps, (await store.get(OWNER))!)
    expect(planned(record)).toEqual([
      ["main", 2n * DAI],
      ["main", DAI],
      ["savings", 4n * DAI],
      ["savings", DAI],
    ])
    expect(record.move?.runs[0]?.m).toBe(4)
  })

  it("moves Savings shares alone, down to a single share, when Main Account holds nothing", async () => {
    const { deps, store } = harness()
    twoTokens(deps, { main: 0n, savings: 1n })
    await store.put(signedRecord("rerooted"))
    const { record } = await moveRotation(deps, (await store.get(OWNER))!)
    expect(planned(record)).toEqual([["savings", 1n]])
    expect(deps.move.send).toHaveBeenCalledWith(
      { token: "savings", amount: "1" },
      expect.objectContaining({ signal: undefined }),
    )
  })

  it("stops on a refused envelope as attention until the user tries again, and pauses when the sponsored uses ran out", async () => {
    const { deps, store, failing } = harness()
    ;(deps.move.send as ReturnType<typeof vi.fn>).mockImplementationOnce(
      failing(new WalletError("backupPasskey.envelopeRefused", "Balance too low")),
    )
    await store.put(signedRecord("rerooted"))
    const parked = (await moveRotation(deps, (await store.get(OWNER))!)).record
    expect(parked).toMatchObject({ phase: "attention", attention: "move", suspended: "rerooted" })
    expect(await resumeRotation(deps, parked)).toEqual({ record: parked })
    expect(deps.move.send).toHaveBeenCalledTimes(1)
    const retried = await retryMove(deps, parked)
    expect(retried).toMatchObject({ wait: "chunk", record: { phase: "rerooted" } })
    expect(retried.record.attention).toBeUndefined()
    expect(deps.move.send).toHaveBeenCalledTimes(2)
    ;(deps.move.usesLeft as ReturnType<typeof vi.fn>).mockResolvedValueOnce(false)
    await store.put(signedRecord("rerooted"))
    expect(await moveRotation(deps, (await store.get(OWNER))!)).toMatchObject({ wait: "uses" })
    expect(deps.move.send).toHaveBeenCalledTimes(2)
  })

  it("retries nothing on a record parked for another reason, leaving it parked", async () => {
    const { deps, store } = harness()
    await store.put(signedRecord("attention", { attention: "route", suspended: "signed" }))
    const parked = (await store.get(OWNER))!
    await expect(retryMove(deps, parked)).rejects.toMatchObject({ code: "phase" })
    expect(await store.get(OWNER)).toEqual(parked)
  })

  it("finishes without a move when nothing is held", async () => {
    const { deps, store, world } = harness()
    world.shape = { notes: [], depositTotal: 0n, balance: 0n }
    await store.put(signedRecord("rerooted"))
    expect((await moveRotation(deps, (await store.get(OWNER))!)).record.phase).toBe("done")
    expect(deps.move.send).not.toHaveBeenCalled()
  })
})
