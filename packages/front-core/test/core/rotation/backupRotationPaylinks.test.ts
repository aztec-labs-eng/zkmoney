import { TxStatus } from "@aztec-labs/stdlib/tx"
import { type TxHashCallback } from "@obsidion/sdk"
import { describe, expect, it, vi } from "vitest"
import {
  moveRotation,
  resumeRotation,
  retryMove,
} from "../../../src/core/rotation/backupRotationFlow"
import { moveDeclined } from "../../../src/engine/backup/rotationTransition"
import { WalletError } from "../../../src/engine/errors"
import { OWNER, signedRecord, word } from "../../__test-helpers__/backupRotation"
import { harness, receipt } from "./rotationFlowHarness"

describe("taking back paylinks", () => {
  it("takes back each open link, one refund at a time, and plans the move once every refund is checkpointed", async () => {
    const { deps, store, world } = harness({ links: ["row-a", "row-b"] })
    await store.put(signedRecord("rerooted"))
    const first = await moveRotation(deps, (await store.get(OWNER))!)
    expect(first.wait).toBe("chunk")
    expect(first.record.refunds?.links).toMatchObject([
      { link: "row-a", state: "submitted", txHash: word(0x101) },
      { link: "row-b", state: "planned" },
    ])
    world.receipts.set(word(0x101), receipt(TxStatus.CHECKPOINTED))
    const second = await moveRotation(deps, first.record)
    expect(second.record.refunds?.links.map((l) => l.state)).toEqual(["mined", "submitted"])
    world.receipts.set(word(0x102), receipt(TxStatus.PROPOSED))
    const included = await moveRotation(deps, second.record)
    expect(included.wait).toBe("chunk")
    expect(included.record.move).toBeUndefined()
    expect(deps.move.send).not.toHaveBeenCalled()
    world.receipts.set(word(0x102), receipt(TxStatus.CHECKPOINTED))
    const moving = await moveRotation(deps, included.record)
    expect(moving.record.move?.runs[0]?.chunks[0]).toMatchObject({ txHash: word(0x103) })
    expect(deps.move.refund).toHaveBeenCalledTimes(2)
    expect(deps.move.links).toHaveBeenCalledTimes(1)
  })

  it("skips a link spent another way, and one claimed between its check and its refund", async () => {
    const { deps, store, world } = harness({
      links: ["row-a", "row-b", "row-c"],
      refundable: { "row-a": "spent" },
    })
    ;(deps.move.refund as ReturnType<typeof vi.fn>).mockImplementationOnce(async () => {
      world.refundable["row-b"] = "spent"
      throw new Error("already spent")
    })
    await store.put(signedRecord("rerooted"))
    const first = await moveRotation(deps, (await store.get(OWNER))!)
    expect(first.wait).toBe("chunk")
    expect(first.record.refunds?.links).toEqual([
      { link: "row-a", state: "skipped" },
      { link: "row-b", state: "skipped" },
      { link: "row-c", state: "planned" },
    ])
    const second = await moveRotation(deps, first.record)
    expect(second.record.refunds?.links[2]).toMatchObject({ state: "submitted" })
    expect(deps.move.refund).toHaveBeenCalledTimes(2)
  })

  it("waits on a link spent in a block no checkpoint holds, and takes it back if a reorg reopens it", async () => {
    const { deps, store, world } = harness({
      links: ["row-a", "row-b"],
      refundable: { "row-a": "spending", "row-b": "spending" },
    })
    await store.put(signedRecord("rerooted"))
    const waiting = await moveRotation(deps, (await store.get(OWNER))!)
    expect(waiting.wait).toBe("chunk")
    expect(waiting.record.refunds?.links.map((l) => l.state)).toEqual(["planned", "planned"])
    expect(deps.move.refund).not.toHaveBeenCalled()
    world.refundable["row-a"] = "spent"
    world.refundable["row-b"] = "now"
    const after = await moveRotation(deps, waiting.record)
    expect(after.record.refunds?.links).toMatchObject([
      { link: "row-a", state: "skipped" },
      { link: "row-b", state: "submitted" },
    ])
  })

  it("keeps a link whose refund failed over a spend no checkpoint holds, to read it again", async () => {
    const { deps, store, world } = harness({ links: ["row-a"] })
    ;(deps.move.refund as ReturnType<typeof vi.fn>).mockImplementationOnce(async () => {
      world.refundable["row-a"] = "spending"
      throw new Error("already spent")
    })
    await store.put(signedRecord("rerooted"))
    const waiting = await moveRotation(deps, (await store.get(OWNER))!)
    expect(waiting.wait).toBe("chunk")
    expect(waiting.record.refunds?.links).toEqual([{ link: "row-a", state: "planned" }])
  })

  it("leaves a refund that failed over an open link to try again, and throws", async () => {
    const { deps, store } = harness({ links: ["row-a"] })
    const proofFailed = new Error("proof failed")
    ;(deps.move.refund as ReturnType<typeof vi.fn>).mockRejectedValueOnce(proofFailed)
    await store.put(signedRecord("rerooted"))
    await expect(moveRotation(deps, (await store.get(OWNER))!)).rejects.toBe(proofFailed)
    expect((await store.get(OWNER))?.refunds?.links).toEqual([{ link: "row-a", state: "planned" }])
  })

  it("keeps a refund whose hash was saved before it failed, and settles it by that hash", async () => {
    const { deps, store, world } = harness({ links: ["row-a"] })
    const refund = deps.move.refund as ReturnType<typeof vi.fn>
    const nodeDown = new Error("node down")
    refund.mockImplementationOnce(async (_l: string, onTxHash: TxHashCallback) => {
      world.receipts.set(word(0x1a), receipt(TxStatus.PENDING))
      await onTxHash(word(0x1a), { expiresAtMs: 5000 })
      throw nodeDown
    })
    await store.put(signedRecord("rerooted"))
    await expect(moveRotation(deps, (await store.get(OWNER))!)).rejects.toBe(nodeDown)
    const kept = (await store.get(OWNER))!
    expect(kept.refunds?.links).toMatchObject([
      { link: "row-a", state: "submitted", txHash: word(0x1a) },
    ])
    world.receipts.set(word(0x1a), receipt(TxStatus.CHECKPOINTED))
    const settled = await moveRotation(deps, kept)
    expect(settled.record.refunds?.links[0]).toMatchObject({ state: "mined" })
    expect(refund).toHaveBeenCalledTimes(1)
  })

  it("waits for the expiry of a link whose cancel window closed under its refund, then reclaims it", async () => {
    const { deps, store, world } = harness({ links: ["row-a"] })
    ;(deps.move.refund as ReturnType<typeof vi.fn>).mockImplementationOnce(async () => {
      world.refundable["row-a"] = "later"
      throw new WalletError("paylink.windowClosed")
    })
    await store.put(signedRecord("rerooted"))
    const waiting = await moveRotation(deps, (await store.get(OWNER))!)
    expect(waiting.wait).toBe("link")
    expect(waiting.record.refunds?.links).toEqual([{ link: "row-a", state: "planned" }])
    world.refundable["row-a"] = "now"
    const reclaimed = await moveRotation(deps, waiting.record)
    expect(reclaimed.record.refunds?.links[0]).toMatchObject({ state: "submitted" })
  })

  it("stops a refund the transfer's envelope refused as attention, until the user tries again", async () => {
    const { deps, store } = harness({ links: ["row-a"] })
    const refund = deps.move.refund as ReturnType<typeof vi.fn>
    refund.mockRejectedValueOnce(
      new WalletError("backupPasskey.envelopeRefused", "Balance too low"),
    )
    await store.put(signedRecord("rerooted"))
    const parked = (await moveRotation(deps, (await store.get(OWNER))!)).record
    expect(parked).toMatchObject({ phase: "attention", attention: "move", suspended: "rerooted" })
    expect(parked.refunds?.links).toEqual([{ link: "row-a", state: "planned" }])
    const retried = await retryMove(deps, parked)
    expect(retried.record.refunds?.links[0]).toMatchObject({ state: "submitted" })
    expect(refund).toHaveBeenCalledTimes(2)
  })

  it("puts a refund back to wait for a tap when its screen closes before the prompt opens", async () => {
    const { deps, store } = harness({ links: ["row-a"] })
    const open = new AbortController()
    ;(deps.move.refund as ReturnType<typeof vi.fn>).mockImplementationOnce(
      async (_l: string, _h: TxHashCallback, signal?: AbortSignal) => {
        open.abort()
        signal?.throwIfAborted()
      },
    )
    await store.put(signedRecord("rerooted"))
    const closed = await moveRotation(deps, (await store.get(OWNER))!, {
      prompt: true,
      signal: open.signal,
    })
    expect(closed.wait).toBe("approval")
    expect(moveDeclined(closed.record)).toBe(false)
    expect(closed.record.refunds?.links).toEqual([{ link: "row-a", state: "planned" }])
  })

  it("plans again a refund another session claimed, then skips it once its link is spent", async () => {
    const { deps, store } = harness({ links: ["row-a"], refundable: { "row-a": "spent" } })
    const claim = { id: "claim-1", session: "life-0" }
    await store.put({
      ...signedRecord("rerooted"),
      refunds: { links: [{ link: "row-a", state: "claimed", claim }] },
    })
    const after = await moveRotation(deps, (await store.get(OWNER))!)
    expect(after.record.refunds?.links).toEqual([{ link: "row-a", state: "skipped" }])
    expect(deps.move.links).not.toHaveBeenCalled()
    expect(deps.move.refund).not.toHaveBeenCalled()
  })

  it("waits for a link too close to its expiry to cancel, then reclaims it", async () => {
    const { deps, store, world } = harness({
      links: ["row-a"],
      refundable: { "row-a": "later" },
    })
    await store.put(signedRecord("rerooted"))
    const waiting = await moveRotation(deps, (await store.get(OWNER))!)
    expect(waiting.wait).toBe("link")
    expect(deps.move.refund).not.toHaveBeenCalled()
    world.refundable["row-a"] = "now"
    const reclaimed = await moveRotation(deps, waiting.record)
    expect(reclaimed.record.refunds?.links[0]).toMatchObject({ state: "submitted" })
  })

  it("asks for a tap before a refund's prompt, but skips a spent link without one", async () => {
    const { deps, store } = harness({
      links: ["row-a", "row-b"],
      refundable: { "row-a": "spent" },
    })
    await store.put(signedRecord("rerooted"))
    const resumed = await resumeRotation(deps, (await store.get(OWNER))!)
    expect(resumed.wait).toBe("approval")
    expect(resumed.record.refunds?.links.map((l) => l.state)).toEqual(["skipped", "planned"])
    expect(deps.move.refund).not.toHaveBeenCalled()
  })

  it("waits for the user after a declined refund prompt, sending nothing until they try again", async () => {
    const { deps, store } = harness({ links: ["row-a"] })
    const refund = deps.move.refund as ReturnType<typeof vi.fn>
    refund.mockRejectedValueOnce(new DOMException("closed", "NotAllowedError"))
    await store.put(signedRecord("rerooted"))
    const declined = await moveRotation(deps, (await store.get(OWNER))!)
    expect(declined.wait).toBe("declined")
    expect(moveDeclined(declined.record)).toBe(true)
    expect(declined.record.refunds?.links).toEqual([{ link: "row-a", state: "planned" }])
    expect((await resumeRotation(deps, declined.record)).wait).toBe("declined")
    const retried = await retryMove(deps, (await store.get(OWNER))!)
    expect(retried.wait).toBe("chunk")
    expect(moveDeclined(retried.record)).toBe(false)
    expect(retried.record.refunds?.links[0]).toMatchObject({ state: "submitted" })
    expect(refund).toHaveBeenCalledTimes(2)
  })

  it("sends no refund while an earlier one is still pending", async () => {
    const { deps, store } = harness({ links: ["row-a", "row-b"] })
    await store.put(signedRecord("rerooted"))
    const first = await moveRotation(deps, (await store.get(OWNER))!)
    const again = await moveRotation(deps, first.record)
    expect(again.wait).toBe("chunk")
    expect(again.record.refunds?.links.map((l) => l.state)).toEqual(["submitted", "planned"])
    expect(deps.move.refund).toHaveBeenCalledTimes(1)
  })

  it("plans the move once every link was skipped", async () => {
    const { deps, store } = harness({
      links: ["row-a", "row-b"],
      refundable: { "row-a": "spent", "row-b": "spent" },
    })
    await store.put(signedRecord("rerooted"))
    const skipped = await moveRotation(deps, (await store.get(OWNER))!)
    expect(skipped.record.refunds?.links.map((l) => l.state)).toEqual(["skipped", "skipped"])
    const moving = await moveRotation(deps, skipped.record)
    expect(moving.record.move?.runs[0]?.chunks[0]).toMatchObject({ state: "submitted" })
    expect(deps.move.refund).not.toHaveBeenCalled()
  })

  it("drops a decline once no refund is left to send", async () => {
    const { deps, store } = harness({ links: ["row-a"] })
    await store.put(
      signedRecord("rerooted", {
        refunds: { links: [{ link: "row-a", state: "skipped" }], declined: true },
      }),
    )
    const next = await moveRotation(deps, (await store.get(OWNER))!)
    expect(next.record.refunds).toEqual({ links: [{ link: "row-a", state: "skipped" }] })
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
