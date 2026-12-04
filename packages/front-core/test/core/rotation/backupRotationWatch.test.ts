import { TxStatus } from "@aztec-labs/stdlib/tx"
import { describe, expect, it } from "vitest"
import {
  resumeRotation,
  watchRotation,
  type FundingRow,
} from "../../../src/core/rotation/backupRotationFlow"
import { cancellable } from "../../../src/engine/backup/rotationTransition"
import { funding, OWNER, SIPA, signedRecord, word } from "../../__test-helpers__/backupRotation"
import { balances, finish, harness, receipt, reopen } from "./rotationFlowHarness"

describe("the watch", () => {
  it("reports a withdrawal row naming another address over the sweep, and the resume keeps it", async () => {
    const { deps, store, world } = harness()
    world.receipts.set(word(30), receipt(TxStatus.FINALIZED))
    world.rows.set("wdraw_backup_attempt-1", {
      phase: "done",
      l2TxHash: word(30),
      startTime: 5,
      recipient: "0x9999",
    })
    world.sweep = { index: "3", blockNumber: 60, blockHash: word(0x60), credited: 1400n }
    await store.put(signedRecord("funded", { fundings: [funding()] }))
    const corrupt = (await watchRotation(deps, (await store.get(OWNER))!)).record
    expect(corrupt).toMatchObject({ phase: "attention", attention: "corrupt", suspended: "funded" })
    expect(corrupt.sweep).toBeUndefined()
    expect(corrupt.fundings[0]?.outcome).toBe("mined")
    const kept = (await resumeRotation(deps, (await store.get(OWNER))!)).record
    expect(kept).toMatchObject({ phase: "attention", attention: "corrupt" })
    expect(deps.reroot).not.toHaveBeenCalled()
  })

  it("holds a finished record until its mined funding reached the deposit address and was swept", async () => {
    const { deps, store, world } = harness()
    const row = (phase: string): FundingRow => ({
      phase,
      l2TxHash: word(30),
      withdrawalId: word(0x77),
      startTime: 5,
      recipient: SIPA,
    })
    world.rows.set("wdraw_backup_attempt-1", row("finalizing_l1"))
    await store.put(finish(signedRecord("done", { fundings: [funding({ outcome: "mined" })] })))
    const parked = (await resumeRotation(deps, (await store.get(OWNER))!)).record
    expect(parked).toMatchObject({ phase: "attention", attention: "stranded", suspended: "done" })
    expect(parked.fundings[0]?.outcome).toBe("mined")
    world.rows.set("wdraw_backup_attempt-1", row("done"))
    world.balance = 1400n
    const landed = (await resumeRotation(deps, parked)).record
    expect(landed).toMatchObject({ phase: "attention", fundings: [{ outcome: "mined" }] })
    expect(landed.rotation?.sharedSecretSalt).toBe(word(9))
    world.balance = 0n
    world.releaseSettled = false
    const reorged = (await resumeRotation(deps, landed)).record
    expect(reorged).toMatchObject({ phase: "attention", fundings: [{ outcome: "mined" }] })
    expect(reorged.rotation?.sharedSecretSalt).toBe(word(9))
    world.releaseSettled = true
    const released = (await resumeRotation(deps, reorged)).record
    expect(released).toMatchObject({ phase: "done", fundings: [{ outcome: "swept" }] })
    expect(released.rotation?.sharedSecretSalt).toBeUndefined()
  })

  it("releases an included funding on the portal's word, before its transaction is finalized on L2", async () => {
    const { deps, store, world, payOp, fundingsNow } = harness()
    await payOp(funding(), word(30))
    world.receipts.set(word(30), receipt(TxStatus.PROVEN))
    world.rows.set("wdraw_backup_attempt-1", {
      phase: "done",
      l2TxHash: word(30),
      withdrawalId: word(0x77),
      startTime: 5,
      recipient: SIPA,
    })
    world.releaseSettled = false
    await store.put(finish(signedRecord("done", { fundings: [funding()] })))
    const parked = (await resumeRotation(deps, (await store.get(OWNER))!)).record
    expect(parked).toMatchObject({ phase: "attention", attention: "stranded", suspended: "done" })
    expect((await fundingsNow(parked.fundings))[0]?.state).toBe("pending")
    world.releaseSettled = true
    const released = (await resumeRotation(deps, parked)).record
    expect(released).toMatchObject({ phase: "done", fundings: [{ outcome: "swept" }] })
    expect(deps.l1.releaseSettled).toHaveBeenCalledWith(word(0x77), {
      number: 100,
      hash: word(0xf1),
    })
  })

  it("never releases an included funding that reverted", async () => {
    const { deps, store, world, payOp, fundingsNow } = harness()
    await payOp(funding(), word(30))
    world.receipts.set(word(30), receipt(TxStatus.PROVEN, true))
    world.rows.set("wdraw_backup_attempt-1", {
      phase: "done",
      l2TxHash: word(30),
      withdrawalId: word(0x77),
      startTime: 5,
      recipient: SIPA,
    })
    await store.put(finish(signedRecord("done", { fundings: [funding()] })))
    const parked = (await resumeRotation(deps, (await store.get(OWNER))!)).record
    expect((await fundingsNow(parked.fundings))[0]?.state).toBe("pending")
    expect(deps.l1.releaseSettled).not.toHaveBeenCalled()
  })

  it("judges every release and the balance behind them at one settled block", async () => {
    const { deps, store, world, payOp } = harness()
    const second = funding({
      attemptId: "attempt-2",
      localId: "wdraw_backup_attempt-2",
      operationId: "withdraw-attempt-2",
    })
    await payOp(funding(), word(30))
    await payOp(second, word(31))
    world.receipts.set(word(30), receipt(TxStatus.FINALIZED))
    world.receipts.set(word(31), receipt(TxStatus.FINALIZED))
    for (const [id, hash] of [
      ["attempt-1", word(30)],
      ["attempt-2", word(31)],
    ] as const) {
      world.rows.set(`wdraw_backup_${id}`, {
        phase: "done",
        l2TxHash: hash,
        withdrawalId: word(0x77),
        startTime: 5,
        recipient: SIPA,
      })
    }
    await store.put(
      finish(
        signedRecord("done", {
          fundings: [funding(), second],
        }),
      ),
    )
    const released = (await resumeRotation(deps, (await store.get(OWNER))!)).record
    expect(released.fundings.map((f) => f.outcome)).toEqual(["swept", "swept"])
    expect(deps.l1.settledBlock).toHaveBeenCalledTimes(1)
    const at = { number: 100, hash: word(0xf1) }
    expect(deps.l1.releaseSettled).toHaveBeenCalledTimes(2)
    expect(deps.l1.releaseSettled).toHaveBeenCalledWith(word(0x77), at)
    expect(deps.l1.sipaBalance).toHaveBeenCalledWith(SIPA, at)
    expect(deps.l1.isSettled).toHaveBeenCalledWith({ blockNumber: 100, blockHash: word(0xf1) })
  })

  it("holds a release whose settled block was replaced under its reads", async () => {
    const { deps, store, world } = harness()
    world.rows.set("wdraw_backup_attempt-1", {
      phase: "done",
      l2TxHash: word(30),
      withdrawalId: word(0x77),
      startTime: 5,
      recipient: SIPA,
    })
    world.settled = false
    await store.put(finish(signedRecord("done", { fundings: [funding({ outcome: "mined" })] })))
    const held = (await resumeRotation(deps, (await store.get(OWNER))!)).record
    expect(held).toMatchObject({ phase: "attention", fundings: [{ outcome: "mined" }] })
    expect(held.rotation?.sharedSecretSalt).toBe(word(9))
    world.settled = true
    const released = (await resumeRotation(deps, held)).record
    expect(released).toMatchObject({ phase: "done", fundings: [{ outcome: "swept" }] })
  })

  it("keeps the salt when a finished record's last funding is released over money at its deposit address", async () => {
    const { deps, store, world } = harness()
    world.rows.set("wdraw_backup_attempt-1", {
      phase: "done",
      l2TxHash: word(30),
      withdrawalId: word(0x77),
      startTime: 5,
      recipient: SIPA,
    })
    balances(deps, 5n, 0n)
    await store.put(finish(signedRecord("done", { fundings: [funding({ outcome: "mined" })] })))
    const parked = (await resumeRotation(deps, (await store.get(OWNER))!)).record
    expect(parked).toMatchObject({
      phase: "attention",
      attention: "stranded",
      suspended: "done",
      unswept: true,
      fundings: [{ outcome: "swept" }],
    })
    expect(parked.rotation?.sharedSecretSalt).toBe(word(9))
  })

  it("keeps a mined funding whose withdrawal row names another transaction as corrupt, salt intact", async () => {
    const { deps, store, world, payOp } = harness()
    await payOp(funding(), word(30))
    world.rows.set("wdraw_backup_attempt-1", {
      phase: "done",
      l2TxHash: word(31),
      withdrawalId: word(0x77),
      startTime: 5,
      recipient: SIPA,
    })
    await store.put(signedRecord("funded", { fundings: [funding({ outcome: "mined" })] }))
    const corrupt = (await resumeRotation(deps, (await store.get(OWNER))!)).record
    expect(corrupt).toMatchObject({ phase: "attention", attention: "corrupt", suspended: "funded" })
    expect(corrupt.fundings[0]?.outcome).toBe("mined")
    expect(corrupt.rotation?.sharedSecretSalt).toBe(word(9))
    world.receipts.set(word(30), receipt(TxStatus.FINALIZED))
    await store.put(signedRecord("funded", { fundings: [funding()] }))
    const pending = (await resumeRotation(deps, (await store.get(OWNER))!)).record
    expect(pending).toMatchObject({ attention: "corrupt", fundings: [{ outcome: "mined" }] })
  })

  it("counts a sweep only once its block is settled, and returns a vanished one to funded", async () => {
    const { deps, store, world } = harness()
    world.sweep = { index: "3", blockNumber: 60, blockHash: word(0x60), credited: 1400n }
    world.settled = false
    await store.put(signedRecord("funded", { fundings: [funding()] }))
    expect(await watchRotation(deps, (await store.get(OWNER))!)).toMatchObject({
      wait: "sweep",
      record: { phase: "funded" },
    })
    world.settled = true
    const swept = (await watchRotation(deps, (await store.get(OWNER))!)).record
    expect(swept.phase).toBe("swept")
    world.sweep = undefined
    const back = (await watchRotation(deps, swept)).record
    expect(back).toMatchObject({ phase: "funded", sweep: undefined })
  })

  it("returns a stranded record whose recorded sweep vanished to funded, readable from a fresh store", async () => {
    const { deps, store, storage } = harness()
    await store.put(
      signedRecord("attention", {
        attention: "stranded",
        suspended: "funded",
        fundings: [funding({ outcome: "mined" })],
        sweep: { index: "3", blockHash: word(0x60), credited: "1400" },
      }),
    )
    const back = (await watchRotation(deps, (await store.get(OWNER))!)).record
    expect(back).toMatchObject({
      phase: "funded",
      sweep: undefined,
      attention: undefined,
      suspended: undefined,
    })
    expect(await reopen(storage).get(OWNER)).toEqual(back)
  })

  it("refuses to watch a finished attempt parked over money at its deposit address", async () => {
    const { deps, store } = harness({ balance: 500n })
    const sweep = { index: "3", blockHash: word(0x60), credited: "1400" }
    const fundings = [funding({ outcome: "swept" })]
    for (const parked of [
      finish(
        signedRecord("attention", { attention: "stranded", suspended: "done", fundings, sweep }),
      ),
      finish(signedRecord("attention", { attention: "stranded", suspended: "done", fundings })),
      finish(
        signedRecord("attention", { attention: "stranded", suspended: "recovered", fundings }),
      ),
    ]) {
      await store.put(parked)
      await expect(watchRotation(deps, parked)).rejects.toMatchObject({
        code: "backupPasskey.recordMoved",
      })
      expect(await store.get(OWNER)).toEqual(parked)
    }
  })

  it("reports money at the deposit address after the sweep on the finished attempt, running nothing twice", async () => {
    const { deps, store, world, landing } = harness()
    world.sweep = { index: "3", blockNumber: 60, blockHash: word(0x60), credited: 1400n }
    await store.put(signedRecord("funded", { fundings: [funding()] }))
    expect((await watchRotation(deps, (await store.get(OWNER))!)).record.phase).toBe("swept")
    await store.put(finish(signedRecord("done", { fundings: [funding({ outcome: "swept" })] })))
    world.balance = 500n
    const parked = (await resumeRotation(deps, (await store.get(OWNER))!)).record
    expect(parked).toMatchObject({ phase: "attention", attention: "stranded", suspended: "done" })
    expect(await resumeRotation(deps, parked)).toEqual({ record: parked })
    expect(deps.reroot).not.toHaveBeenCalled()
    expect(deps.move.send).not.toHaveBeenCalled()
    expect(cancellable(parked, await landing(parked))).toBe(false)
    world.balance = 0n
    const released = (await resumeRotation(deps, parked)).record
    expect(released.phase).toBe("done")
    expect(await resumeRotation(deps, released)).toEqual({ record: released })
  })

  it("reports a finished attempt stranded over money mined at its deposit address but not yet settled", async () => {
    const { deps, store } = harness()
    balances(deps, 5n, 0n)
    await store.put(finish(signedRecord("done", { fundings: [funding({ outcome: "swept" })] })))
    const parked = (await resumeRotation(deps, (await store.get(OWNER))!)).record
    expect(parked).toMatchObject({ phase: "attention", attention: "stranded", suspended: "done" })
  })
})
