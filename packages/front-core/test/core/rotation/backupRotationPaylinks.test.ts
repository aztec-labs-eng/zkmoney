import { TxStatus } from "@aztec-labs/stdlib/tx"
import { TxRejectedError } from "@obsidion/sdk"
import { describe, expect, it, vi } from "vitest"
import {
  moveRotation,
  resumeRotation,
  retryMove,
} from "../../../src/core/rotation/backupRotationFlow"
import { moveDeclined } from "../../../src/engine/backup/rotationTransition"
import { WalletError } from "../../../src/engine/errors"
import { OWNER, signedRecord, word } from "../../__test-helpers__/backupRotation"
import { harness, heldSendEnded, receipt, refuseWrites } from "./rotationFlowHarness"

describe("taking back paylinks", () => {
  it("takes back each open link, one refund at a time, and plans the move once every refund is checkpointed", async () => {
    const { deps, store, world, joined, statesOf } = harness({ links: ["row-a", "row-b"] })
    await store.put(signedRecord("rerooted"))
    const first = await moveRotation(deps, (await store.get(OWNER))!)
    expect(first.wait).toBe("chunk")
    expect(await Promise.all(first.record.refunds!.links.map(joined))).toMatchObject([
      { link: "row-a", state: "submitted", txHash: word(0x101) },
      { link: "row-b", state: "planned" },
    ])
    world.receipts.set(word(0x101), receipt(TxStatus.CHECKPOINTED))
    const second = await moveRotation(deps, first.record)
    expect(await statesOf(second.record.refunds!.links)).toEqual(["mined", "submitted"])
    world.receipts.set(word(0x102), receipt(TxStatus.PROPOSED))
    const included = await moveRotation(deps, second.record)
    expect(included.wait).toBe("chunk")
    expect(included.record.move).toBeUndefined()
    expect(deps.move.send).not.toHaveBeenCalled()
    world.receipts.set(word(0x102), receipt(TxStatus.CHECKPOINTED))
    const moving = await moveRotation(deps, included.record)
    expect(await joined(moving.record.move!.runs[0]!.chunks[0]!)).toMatchObject({
      txHash: word(0x103),
    })
    expect(deps.move.refund).toHaveBeenCalledTimes(2)
    expect(deps.move.links).toHaveBeenCalledTimes(1)
  })

  it("skips a link spent another way, and one claimed between its check and its refund", async () => {
    const { deps, store, world, joined, asRefund } = harness({
      links: ["row-a", "row-b", "row-c"],
      refundable: { "row-a": "spent" },
    })
    ;(deps.move.refund as ReturnType<typeof vi.fn>).mockImplementationOnce(
      asRefund(async () => {
        world.refundable["row-b"] = "spent"
        throw new Error("already spent")
      }),
    )
    await store.put(signedRecord("rerooted"))
    const first = await moveRotation(deps, (await store.get(OWNER))!)
    expect(first.wait).toBe("chunk")
    expect(await Promise.all(first.record.refunds!.links.map(joined))).toEqual([
      { link: "row-a", skipped: true, state: "skipped" },
      { link: "row-b", skipped: true, state: "skipped" },
      { link: "row-c", state: "planned" },
    ])
    const second = await moveRotation(deps, first.record)
    expect(await joined(second.record.refunds!.links[2]!)).toMatchObject({ state: "submitted" })
    expect(deps.move.refund).toHaveBeenCalledTimes(2)
  })

  it("waits on a link spent in a block no checkpoint holds, and takes it back if a reorg reopens it", async () => {
    const { deps, store, world, joined, statesOf } = harness({
      links: ["row-a", "row-b"],
      refundable: { "row-a": "spending", "row-b": "spending" },
    })
    await store.put(signedRecord("rerooted"))
    const waiting = await moveRotation(deps, (await store.get(OWNER))!)
    expect(waiting.wait).toBe("chunk")
    expect(await statesOf(waiting.record.refunds!.links)).toEqual(["planned", "planned"])
    expect(deps.move.refund).not.toHaveBeenCalled()
    world.refundable["row-a"] = "spent"
    world.refundable["row-b"] = "now"
    const after = await moveRotation(deps, waiting.record)
    expect(await Promise.all(after.record.refunds!.links.map(joined))).toMatchObject([
      { link: "row-a", skipped: true, state: "skipped" },
      { link: "row-b", state: "submitted" },
    ])
  })

  it("keeps a link whose refund failed over a spend no checkpoint holds, to read it again", async () => {
    const { deps, store, world, joined, asRefund } = harness({ links: ["row-a"] })
    ;(deps.move.refund as ReturnType<typeof vi.fn>).mockImplementationOnce(
      asRefund(async () => {
        world.refundable["row-a"] = "spending"
        throw new Error("already spent")
      }),
    )
    await store.put(signedRecord("rerooted"))
    const waiting = await moveRotation(deps, (await store.get(OWNER))!)
    expect(waiting.wait).toBe("chunk")
    expect(await Promise.all(waiting.record.refunds!.links.map(joined))).toEqual([
      { link: "row-a", state: "planned" },
    ])
  })

  it("leaves a refund that failed over an open link to try again, and throws", async () => {
    const { deps, store, joined, failingRefund } = harness({ links: ["row-a"] })
    const proofFailed = new Error("proof failed")
    ;(deps.move.refund as ReturnType<typeof vi.fn>).mockImplementationOnce(
      failingRefund(proofFailed),
    )
    await store.put(signedRecord("rerooted"))
    await expect(moveRotation(deps, (await store.get(OWNER))!)).rejects.toBe(proofFailed)
    expect(await Promise.all((await store.get(OWNER))!.refunds!.links.map(joined))).toEqual([
      { link: "row-a", state: "planned" },
    ])
  })

  it("parks a refused refund when neither its link reads nor a write over its claim saves, and logs each", async () => {
    const { deps, store, asRefund } = harness({ links: ["row-a"] })
    const diskFull = new Error("disk full")
    const unread = new Error("rpc")
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined)
    ;(deps.move.refund as ReturnType<typeof vi.fn>).mockImplementationOnce(
      asRefund(async (_l, onTxHash) => {
        await onTxHash(word(0x1ff), { expiresAtMs: 5000 })
        ;(deps.move.refundable as ReturnType<typeof vi.fn>).mockRejectedValueOnce(unread)
        throw new TxRejectedError(word(0x1ff), new Error("Invalid tx: Invalid proof"), [
          "Invalid proof",
        ])
      }),
    )
    refuseWrites(deps, diskFull, heldSendEnded)
    await store.put(signedRecord("rerooted"))
    const parked = await moveRotation(deps, (await store.get(OWNER))!)
    expect(parked.record).toMatchObject({ phase: "attention", attention: "move" })
    expect(warn.mock.calls.filter(([, err]) => err === unread || err === diskFull)).toEqual([
      ["[paylink.statusUnread]", unread],
      ["[backupPasskey.recordUnsaved]", diskFull],
      ["[backupPasskey.recordUnsaved]", diskFull],
    ])
    warn.mockRestore()
  })

  it("keeps a refund whose hash was saved before it failed, and settles it by that hash", async () => {
    const { deps, store, world, joined, asRefund } = harness({ links: ["row-a"] })
    const refund = deps.move.refund as ReturnType<typeof vi.fn>
    const nodeDown = new Error("node down")
    refund.mockImplementationOnce(
      asRefund(async (_l, onTxHash) => {
        world.receipts.set(word(0x1a), receipt(TxStatus.PENDING))
        await onTxHash(word(0x1a), { expiresAtMs: 5000 })
        throw nodeDown
      }),
    )
    await store.put(signedRecord("rerooted"))
    await expect(moveRotation(deps, (await store.get(OWNER))!)).rejects.toBe(nodeDown)
    const kept = (await store.get(OWNER))!
    expect(await Promise.all(kept.refunds!.links.map(joined))).toMatchObject([
      { link: "row-a", state: "submitted", txHash: word(0x1a) },
    ])
    world.receipts.set(word(0x1a), receipt(TxStatus.CHECKPOINTED))
    const settled = await moveRotation(deps, kept)
    expect(await joined(settled.record.refunds!.links[0]!)).toMatchObject({ state: "mined" })
    expect(refund).toHaveBeenCalledTimes(1)
  })

  it("waits for the expiry of a link whose cancel window closed under its refund, then reclaims it", async () => {
    const { deps, store, world, joined, asRefund } = harness({ links: ["row-a"] })
    ;(deps.move.refund as ReturnType<typeof vi.fn>).mockImplementationOnce(
      asRefund(async () => {
        world.refundable["row-a"] = "later"
        throw new WalletError("paylink.windowClosed")
      }),
    )
    await store.put(signedRecord("rerooted"))
    const waiting = await moveRotation(deps, (await store.get(OWNER))!)
    expect(waiting.wait).toBe("link")
    expect(await Promise.all(waiting.record.refunds!.links.map(joined))).toEqual([
      { link: "row-a", state: "planned" },
    ])
    world.refundable["row-a"] = "now"
    const reclaimed = await moveRotation(deps, waiting.record)
    expect(await joined(reclaimed.record.refunds!.links[0]!)).toMatchObject({ state: "submitted" })
  })

  it("stops a refund the transfer's envelope refused as attention, until the user tries again", async () => {
    const { deps, store, joined, failingRefund } = harness({ links: ["row-a"] })
    const refund = deps.move.refund as ReturnType<typeof vi.fn>
    refund.mockImplementationOnce(
      failingRefund(new WalletError("backupPasskey.envelopeRefused", "Balance too low")),
    )
    await store.put(signedRecord("rerooted"))
    const parked = (await moveRotation(deps, (await store.get(OWNER))!)).record
    expect(parked).toMatchObject({ phase: "attention", attention: "move", suspended: "rerooted" })
    expect(await Promise.all(parked.refunds!.links.map(joined))).toEqual([
      { link: "row-a", state: "planned" },
    ])
    const retried = await retryMove(deps, parked)
    expect(await joined(retried.record.refunds!.links[0]!)).toMatchObject({ state: "submitted" })
    expect(refund).toHaveBeenCalledTimes(2)
  })

  it("puts a refund back to wait for a tap when its screen closes before the prompt opens", async () => {
    const { deps, store, joined, asRefund } = harness({ links: ["row-a"] })
    const open = new AbortController()
    ;(deps.move.refund as ReturnType<typeof vi.fn>).mockImplementationOnce(
      asRefund(async (_l, _h, signal) => {
        open.abort()
        signal?.throwIfAborted()
      }),
    )
    await store.put(signedRecord("rerooted"))
    const closed = await moveRotation(deps, (await store.get(OWNER))!, {
      prompt: true,
      signal: open.signal,
    })
    expect(closed.wait).toBe("approval")
    expect(moveDeclined(closed.record)).toBe(false)
    expect(await Promise.all(closed.record.refunds!.links.map(joined))).toEqual([
      { link: "row-a", state: "planned" },
    ])
  })

  it("plans again a refund another session claimed, then skips it once its link is spent", async () => {
    const { deps, store, joined } = harness({ links: ["row-a"], refundable: { "row-a": "spent" } })
    await store.put({
      ...signedRecord("rerooted"),
      refunds: { links: [{ link: "row-a", operationId: "paylink-refund-0" }] },
    })
    const after = await moveRotation(deps, (await store.get(OWNER))!)
    expect(await Promise.all(after.record.refunds!.links.map(joined))).toEqual([
      { link: "row-a", skipped: true, state: "skipped" },
    ])
    expect(deps.move.links).not.toHaveBeenCalled()
    expect(deps.move.refund).not.toHaveBeenCalled()
  })

  it("waits for a link too close to its expiry to cancel, then reclaims it", async () => {
    const { deps, store, world, joined } = harness({
      links: ["row-a"],
      refundable: { "row-a": "later" },
    })
    await store.put(signedRecord("rerooted"))
    const waiting = await moveRotation(deps, (await store.get(OWNER))!)
    expect(waiting.wait).toBe("link")
    expect(deps.move.refund).not.toHaveBeenCalled()
    world.refundable["row-a"] = "now"
    const reclaimed = await moveRotation(deps, waiting.record)
    expect(await joined(reclaimed.record.refunds!.links[0]!)).toMatchObject({ state: "submitted" })
  })

  it("asks for a tap before a refund's prompt, but skips a spent link without one", async () => {
    const { deps, store, statesOf } = harness({
      links: ["row-a", "row-b"],
      refundable: { "row-a": "spent" },
    })
    await store.put(signedRecord("rerooted"))
    const resumed = await resumeRotation(deps, (await store.get(OWNER))!)
    expect(resumed.wait).toBe("approval")
    expect(await statesOf(resumed.record.refunds!.links)).toEqual(["skipped", "planned"])
    expect(deps.move.refund).not.toHaveBeenCalled()
  })

  it("waits for the user after a declined refund prompt, sending nothing until they try again", async () => {
    const { deps, store, joined, failingRefund } = harness({ links: ["row-a"] })
    const refund = deps.move.refund as ReturnType<typeof vi.fn>
    refund.mockImplementationOnce(failingRefund(new DOMException("closed", "NotAllowedError")))
    await store.put(signedRecord("rerooted"))
    const declined = await moveRotation(deps, (await store.get(OWNER))!)
    expect(declined.wait).toBe("declined")
    expect(moveDeclined(declined.record)).toBe(true)
    expect(await Promise.all(declined.record.refunds!.links.map(joined))).toEqual([
      { link: "row-a", state: "planned" },
    ])
    expect((await resumeRotation(deps, declined.record)).wait).toBe("declined")
    const retried = await retryMove(deps, (await store.get(OWNER))!)
    expect(retried.wait).toBe("chunk")
    expect(moveDeclined(retried.record)).toBe(false)
    expect(await joined(retried.record.refunds!.links[0]!)).toMatchObject({ state: "submitted" })
    expect(refund).toHaveBeenCalledTimes(2)
  })

  it("sends no refund while an earlier one is still pending", async () => {
    const { deps, store, statesOf } = harness({ links: ["row-a", "row-b"] })
    await store.put(signedRecord("rerooted"))
    const first = await moveRotation(deps, (await store.get(OWNER))!)
    const again = await moveRotation(deps, first.record)
    expect(again.wait).toBe("chunk")
    expect(await statesOf(again.record.refunds!.links)).toEqual(["submitted", "planned"])
    expect(deps.move.refund).toHaveBeenCalledTimes(1)
  })

  it("plans the move once every link was skipped", async () => {
    const { deps, store, joined, statesOf } = harness({
      links: ["row-a", "row-b"],
      refundable: { "row-a": "spent", "row-b": "spent" },
    })
    await store.put(signedRecord("rerooted"))
    const skipped = await moveRotation(deps, (await store.get(OWNER))!)
    expect(await statesOf(skipped.record.refunds!.links)).toEqual(["skipped", "skipped"])
    const moving = await moveRotation(deps, skipped.record)
    expect(await joined(moving.record.move!.runs[0]!.chunks[0]!)).toMatchObject({
      state: "submitted",
    })
    expect(deps.move.refund).not.toHaveBeenCalled()
  })

  it("drops a decline once no refund is left to send", async () => {
    const { deps, store } = harness({ links: ["row-a"] })
    await store.put(
      signedRecord("rerooted", {
        refunds: { links: [{ link: "row-a", skipped: true }], declined: true },
      }),
    )
    const next = await moveRotation(deps, (await store.get(OWNER))!)
    expect(next.record.refunds).toEqual({ links: [{ link: "row-a", skipped: true }] })
    expect(moveDeclined(next.record)).toBe(false)
  })

  it("takes back nothing on a record whose move already planned a run", async () => {
    const { deps, store, world } = harness({ links: ["row-a"] })
    await store.put(signedRecord("rerooted"))
    world.links = []
    const first = await moveRotation(deps, (await store.get(OWNER))!)
    const { refunds: _r, ...planned } = first.record
    await store.put(planned)
    world.links = ["row-a"]
    world.receipts.set(word(0x101), receipt(TxStatus.CHECKPOINTED))
    const next = await moveRotation(deps, (await store.get(OWNER))!)
    expect(next.record.refunds).toBeUndefined()
    expect(deps.move.refund).not.toHaveBeenCalled()
  })
})
