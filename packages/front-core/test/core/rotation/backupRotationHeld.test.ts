import { TxStatus } from "@aztec-labs/stdlib/tx"
import { describe, expect, it, vi } from "vitest"
import {
  PUBLISH_BOUND,
  PUBLISH_INTERVAL_MS,
  resumeRotation,
  watchRotation,
} from "../../../src/core/rotation/backupRotationFlow"
import { cancellable } from "../../../src/engine/backup/rotationTransition"
import { type BackupPublish } from "../../../src/engine/backup/backupRotations"
import {
  funding,
  OWNER,
  signedRecord,
  storedRotation,
  word,
} from "../../__test-helpers__/backupRotation"
import { balances, finish, harness, receipt, reopen } from "./rotationFlowHarness"

describe("the watch", () => {
  it("reports a funded address unswept at the publish bound as stranded, until a late sweep supersedes it", async () => {
    const { deps, store, world } = harness()
    world.balance = 1400n
    await store.put(
      signedRecord("funded", {
        fundings: [funding()],
        publish: { count: PUBLISH_BOUND, history: [] },
      }),
    )
    const parked = (await watchRotation(deps, (await store.get(OWNER))!)).record
    expect(parked).toMatchObject({ attention: "stranded", suspended: "funded" })
    expect(await resumeRotation(deps, parked)).toMatchObject({ record: { phase: "attention" } })
    world.sweep = { index: "3", blockNumber: 60, blockHash: word(0x60), credited: 1400n }
    const swept = (await resumeRotation(deps, parked)).record
    expect(swept).toMatchObject({ phase: "swept", attention: undefined, suspended: undefined })
  })

  it("keeps waiting on the sweep at the publish bound while money at the deposit address is not yet settled", async () => {
    const { deps, store } = harness()
    balances(deps, 1400n, 0n)
    await store.put(
      signedRecord("funded", {
        fundings: [funding()],
        publish: { count: PUBLISH_BOUND, history: [] },
      }),
    )
    const watched = await watchRotation(deps, (await store.get(OWNER))!)
    expect(watched).toMatchObject({ record: { phase: "funded" }, wait: "sweep" })
  })

  it("keeps the time a stranded hold began while polls save it, and drops it once the hold ends", async () => {
    const { deps, store, world } = harness()
    world.balance = 1400n
    await store.put(
      signedRecord("funded", {
        fundings: [funding()],
        publish: { count: PUBLISH_BOUND, history: [] },
      }),
    )
    world.clock.t = 1000
    const parked = (await watchRotation(deps, (await store.get(OWNER))!)).record
    expect(parked).toMatchObject({ attention: "stranded", heldAt: 1000 })
    world.clock.t = 2000
    const polled = (await resumeRotation(deps, parked)).record
    expect(polled).toMatchObject({ attention: "stranded", heldAt: 1000, updatedAt: 2000 })
    world.sweep = { index: "3", blockNumber: 60, blockHash: word(0x60), credited: 1400n }
    const swept = (await resumeRotation(deps, polled)).record
    expect(swept.phase).toBe("swept")
    expect(swept).not.toHaveProperty("heldAt")
  })

  it("stamps a held record again when its hold changes reason", async () => {
    const { deps, store, world } = harness()
    world.balance = 1400n
    await store.put(
      signedRecord("funded", {
        fundings: [funding()],
        publish: { count: PUBLISH_BOUND, history: [] },
      }),
    )
    world.clock.t = 1000
    const parked = (await watchRotation(deps, (await store.get(OWNER))!)).record
    expect(parked).toMatchObject({ attention: "stranded", heldAt: 1000 })
    world.rows.set("wdraw_backup_attempt-1", {
      phase: "l2_mined",
      l2TxHash: word(0x55),
      startTime: 1500,
      recipient: "0x9999",
    })
    world.sweep = { index: "3", blockNumber: 60, blockHash: word(0x60), credited: 1400n }
    world.clock.t = 2000
    const corrupt = (await resumeRotation(deps, parked)).record
    expect(corrupt).toMatchObject({ attention: "corrupt", heldAt: 2000 })
  })

  it("publishes a funded, unswept address again once the interval passed, under the bound", async () => {
    const { deps, store, world } = harness()
    world.receipts.set(word(30), receipt(TxStatus.FINALIZED))
    const landed = { l2Block: 7, at: 1 }
    const publish = (count: number, lastAt: number) => ({ count, lastAt, history: [landed] })
    const funded = (publish: BackupPublish) =>
      signedRecord("funded", { fundings: [funding()], publish })

    await store.put(funded(publish(1, world.clock.t - PUBLISH_INTERVAL_MS)))
    expect(await watchRotation(deps, (await store.get(OWNER))!)).toMatchObject({ wait: "sweep" })
    expect(deps.republish).toHaveBeenCalledTimes(1)
    expect(deps.republish).toHaveBeenCalledWith(expect.objectContaining({ phase: "funded" }))

    await store.put(funded(publish(2, world.clock.t - 1)))
    await watchRotation(deps, (await store.get(OWNER))!)
    expect(deps.republish).toHaveBeenCalledTimes(1)

    await store.put(funded(publish(PUBLISH_BOUND, world.clock.t - PUBLISH_INTERVAL_MS)))
    await watchRotation(deps, (await store.get(OWNER))!)
    expect(deps.republish).toHaveBeenCalledTimes(1)

    // Never landed: the first publication is still the ledger's to make.
    await store.put(funded({ count: 1, lastAt: 1, history: [] }))
    await watchRotation(deps, (await store.get(OWNER))!)
    expect(deps.republish).toHaveBeenCalledTimes(1)
  })

  it("reports a route that died after the funding", async () => {
    const { deps, store } = harness()
    ;(deps.route as ReturnType<typeof vi.fn>).mockResolvedValueOnce("route")
    await store.put(signedRecord("funded", { fundings: [funding()] }))
    expect((await watchRotation(deps, (await store.get(OWNER))!)).record).toMatchObject({
      attention: "route",
    })
  })

  const strandedRecord = (fundings = [funding({ outcome: "mined" })]) =>
    signedRecord("attention", {
      attention: "stranded",
      suspended: "funded",
      fundings,
      publish: { count: PUBLISH_BOUND, history: [] },
    })

  it("keeps the corrupt verdict a stranded re-read reached, and installs nothing over it", async () => {
    const { deps, store, world } = harness()
    world.sweep = { index: "3", blockNumber: 60, blockHash: word(0x60), credited: 1400n }
    world.rows.set("wdraw_backup_attempt-1", {
      phase: "done",
      l2TxHash: word(30),
      startTime: 5,
      recipient: "0x9999",
    })
    // The resume's own reconciliation sees no row; the watch it runs next does.
    ;(deps.tracker.row as ReturnType<typeof vi.fn>).mockResolvedValueOnce(undefined)
    ;(deps.fundability as ReturnType<typeof vi.fn>).mockResolvedValue("applied")
    await store.put(strandedRecord())
    const kept = (await resumeRotation(deps, (await store.get(OWNER))!)).record
    expect(kept).toMatchObject({ phase: "attention", attention: "corrupt", suspended: "funded" })
    expect(kept.sweep).toBeUndefined()
    expect(deps.reroot).not.toHaveBeenCalled()
  })

  it("re-roots a stranded attempt whose change ran directly, and reports its money to the end", async () => {
    const { deps, store, world } = harness()
    world.balance = 1400n
    world.shape = { notes: [], depositTotal: 0n, balance: 0n }
    ;(deps.fundability as ReturnType<typeof vi.fn>).mockResolvedValue("applied")
    await store.put(strandedRecord())
    const rerooted = (await resumeRotation(deps, (await store.get(OWNER))!)).record
    expect(rerooted).toMatchObject({
      phase: "rerooted",
      installed: { blockHash: word(0xf1) },
      unswept: true,
    })
    expect([rerooted.attention, rerooted.suspended]).toEqual([undefined, undefined])
    const parked = (await resumeRotation(deps, rerooted)).record
    expect(parked).toMatchObject({
      phase: "attention",
      attention: "stranded",
      suspended: "done",
      unswept: true,
    })
    expect(parked.rotation?.sharedSecretSalt).toBe(word(9))
    expect(parked.rotation?.signature).toBeUndefined()
    const reloaded = (await store.get(OWNER))!
    expect(await resumeRotation(deps, reloaded)).toEqual({ record: reloaded })
    expect(deps.reroot).toHaveBeenCalledTimes(1)
    expect(deps.move.send).not.toHaveBeenCalled()
    world.balance = 0n
    expect((await resumeRotation(deps, reloaded)).record).toMatchObject({
      phase: "attention",
      fundings: [{ outcome: "mined" }],
    })
    expect((await store.get(OWNER))?.rotation?.sharedSecretSalt).toBe(word(9))
  })

  it("parks a change installed directly while its funding was still landing, keeping the salt", async () => {
    const { deps, store, world, payOp } = harness()
    world.shape = { notes: [], depositTotal: 0n, balance: 0n }
    ;(deps.fundability as ReturnType<typeof vi.fn>).mockResolvedValue("applied")
    await payOp(funding(), word(30))
    await store.put(signedRecord("funded", { fundings: [funding({ expiresAtMs: 5000 })] }))
    const rerooted = (await resumeRotation(deps, (await store.get(OWNER))!)).record
    expect(rerooted.phase).toBe("rerooted")
    expect(rerooted.unswept).toBeUndefined()
    const parked = (await resumeRotation(deps, rerooted)).record
    expect(parked).toMatchObject({ phase: "attention", attention: "stranded", suspended: "done" })
    expect(parked.rotation?.sharedSecretSalt).toBe(word(9))
    world.receipts.set(word(30), receipt(TxStatus.FINALIZED))
    world.balance = 1400n
    const landed = (await resumeRotation(deps, parked)).record
    expect(landed).toMatchObject({ phase: "attention", fundings: [{ outcome: "mined" }] })
    expect(landed.rotation?.sharedSecretSalt).toBe(word(9))
  })

  it("keeps a pre-install stranded report while money at its deposit address is not yet settled", async () => {
    const { deps, store } = harness()
    balances(deps, 5n, 0n)
    ;(deps.fundability as ReturnType<typeof vi.fn>).mockResolvedValue("superseded")
    const parked = signedRecord("attention", { attention: "stranded", suspended: "signed" })
    await store.put(parked)
    const kept = (await resumeRotation(deps, parked)).record
    expect(kept).toMatchObject({ phase: "attention", attention: "stranded", suspended: "signed" })
    expect(kept.rotation?.sharedSecretSalt).toBe(storedRotation().sharedSecretSalt)
  })

  it("keeps a finished attempt parked while money at its deposit address is not yet settled", async () => {
    const { deps, store } = harness()
    balances(deps, 5n, 0n)
    const parked = finish(
      signedRecord("attention", {
        attention: "stranded",
        suspended: "done",
        fundings: [funding({ outcome: "swept" })],
      }),
    )
    await store.put(parked)
    const kept = (await resumeRotation(deps, (await store.get(OWNER))!)).record
    expect(kept).toMatchObject({ phase: "attention", attention: "stranded", suspended: "done" })
    expect(kept.rotation?.sharedSecretSalt).toBe(storedRotation().sharedSecretSalt)
  })

  it("returns a parked attempt to done once nothing can land at its deposit address and nothing is held", async () => {
    const { deps, store, world, operations, payOp, fundingsNow } = harness()
    world.balance = 1400n
    world.shape = { notes: [], depositTotal: 0n, balance: 0n }
    ;(deps.fundability as ReturnType<typeof vi.fn>).mockResolvedValue("applied")
    await payOp(funding(), word(30))
    await store.put(strandedRecord([funding({ expiresAtMs: 5000 })]))
    const rerooted = (await resumeRotation(deps, (await store.get(OWNER))!)).record
    const parked = (await resumeRotation(deps, rerooted)).record
    expect(parked).toMatchObject({ phase: "attention", suspended: "done", unswept: true })
    // The settle Task fails the send, and the chain passes its expiry without it.
    await operations.resolveSent(deps.node)
    world.clock.t = 5001
    world.finalizedAt = 5001
    const dead = (await resumeRotation(deps, parked)).record
    expect(dead.phase).toBe("attention")
    expect((await fundingsNow(dead.fundings))[0]?.state).toBe("dead")
    world.balance = 0n
    const released = (await resumeRotation(deps, dead)).record
    expect(released).toMatchObject({ phase: "done", attention: undefined, unswept: undefined })
    expect(released.rotation?.sharedSecretSalt).toBeUndefined()
  })

  it("declines a stale watch over a record that ended meanwhile, so a fresh load reads it", async () => {
    const { deps, store, world, storage } = harness()
    world.balance = 1400n
    world.shape = { notes: [], depositTotal: 0n, balance: 0n }
    ;(deps.fundability as ReturnType<typeof vi.fn>).mockResolvedValue("applied")
    await store.put(strandedRecord())
    let release!: () => void
    const reading = new Promise<void>((r) => (release = r))
    ;(deps.l1.sweep as ReturnType<typeof vi.fn>).mockImplementationOnce(async () => {
      await reading
      return { index: "3", blockNumber: 60, blockHash: word(0x60), credited: 1400n }
    })
    const stale = watchRotation(deps, (await store.get(OWNER))!)
    await new Promise((r) => setTimeout(r, 0))
    const rerooted = (await resumeRotation(deps, (await store.get(OWNER))!)).record
    const parked = (await resumeRotation(deps, rerooted)).record
    expect(parked).toMatchObject({ phase: "attention", suspended: "done" })
    release()
    await expect(stale).rejects.toMatchObject({ code: "backupPasskey.recordMoved" })
    expect(await reopen(storage).get(OWNER)).toEqual(parked)
  })

  it("keeps the unswept mark through a re-root that failed after the install was written", async () => {
    const { deps, store, world } = harness()
    world.balance = 1400n
    ;(deps.fundability as ReturnType<typeof vi.fn>).mockResolvedValue("applied")
    const rebindFailed = new Error("rebind failed")
    ;(deps.reroot as ReturnType<typeof vi.fn>).mockRejectedValueOnce(rebindFailed)
    await store.put(strandedRecord())
    await expect(resumeRotation(deps, (await store.get(OWNER))!)).rejects.toBe(rebindFailed)
    const installed = await store.get(OWNER)
    expect(installed).toMatchObject({ phase: "installed", unswept: true })
    expect(installed?.attention).toBeUndefined()
    expect((await resumeRotation(deps, (await store.get(OWNER))!)).record).toMatchObject({
      phase: "rerooted",
      unswept: true,
    })
  })

  it("takes a settled sweep on a funded attempt parked over its route, and judges its funding there", async () => {
    const { deps, store, world, operations, payOp, fundingsNow, landing } = harness()
    ;(deps.route as ReturnType<typeof vi.fn>).mockResolvedValue("route")
    world.receipts.set(word(30), receipt(TxStatus.FINALIZED))
    await payOp(funding(), word(30))
    await store.put(
      signedRecord("attention", {
        attention: "route",
        suspended: "funded",
        fundings: [funding()],
      }),
    )
    const parked = (await resumeRotation(deps, (await store.get(OWNER))!)).record
    expect(parked).toMatchObject({ phase: "attention", suspended: "funded" })
    expect(parked.fundings[0]?.outcome).toBe("mined")
    world.sweep = { index: "3", blockNumber: 60, blockHash: word(0x60), credited: 1400n }
    const moved = (await resumeRotation(deps, parked)).record
    expect(moved).toMatchObject({ phase: "rerooted" })
    expect([moved.attention, moved.suspended]).toEqual([undefined, undefined])
    world.sweep = undefined
    const late = funding({
      attemptId: "attempt-2",
      localId: "wdraw_backup_attempt-2",
      operationId: "withdraw-attempt-2",
      expiresAtMs: 100,
    })
    await payOp(late, word(31))
    // The settle Task fails the send, and the chain passes its expiry without it.
    await operations.resolveSent(deps.node)
    world.finalizedAt = 101
    await store.put(
      signedRecord("attention", { attention: "route", suspended: "funded", fundings: [late] }),
    )
    const dead = (await resumeRotation(deps, (await store.get(OWNER))!)).record
    expect(dead).toMatchObject({ phase: "attention", suspended: "published" })
    expect((await fundingsNow(dead.fundings))[0]?.state).toBe("dead")
    expect(cancellable(dead, await landing(dead))).toBe(true)
  })

  it("watches nothing past the sweep", async () => {
    const { deps, store } = harness()
    await store.put(
      signedRecord("rerooted", { sweep: { index: "3", blockHash: word(0x60), credited: "1400" } }),
    )
    await expect(watchRotation(deps, (await store.get(OWNER))!)).rejects.toMatchObject({
      code: "backupPasskey.recordMoved",
    })
    expect((await store.get(OWNER))?.phase).toBe("rerooted")
  })
})
