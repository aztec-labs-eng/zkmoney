import { TxStatus } from "@aztec-labs/stdlib/tx"
import { BackupSetConflictError, VerificationUnavailableError } from "@obsidion/sdk"
import { describe, expect, it, vi } from "vitest"
import {
  cancelRotation,
  fundRotation,
  publishRotation,
  resumeRotation,
  type FundingRow,
} from "../../../src/core/rotation/backupRotationFlow"
import { cancellable } from "../../../src/engine/backup/rotationTransition"
import {
  funding,
  OWNER,
  PLAN,
  SIPA,
  signedRecord,
  storedRotation,
  unsentFunding,
  word,
} from "../../__test-helpers__/backupRotation"
import {
  balances,
  CORRUPT,
  DEPOSITING,
  finish,
  FLOOR,
  harness,
  receipt,
  VERIFIED,
} from "./rotationFlowHarness"

describe("resume: reconciliation before any precondition", () => {
  it("leaves a record it cannot verify as it is", async () => {
    const { deps, store } = harness()
    ;(deps.verify as ReturnType<typeof vi.fn>).mockRejectedValueOnce(
      new VerificationUnavailableError("the keys", new Error("down")),
    )
    const record = signedRecord("published")
    await store.put(record)
    expect(await resumeRotation(deps, record)).toEqual({ record, wait: "unverifiable" })
    expect(deps.fundability).not.toHaveBeenCalled()
  })

  it("keeps a corrupt record as attention, deletable only without funding evidence", async () => {
    const { deps, store, world, landing } = harness()
    ;(deps.verify as ReturnType<typeof vi.fn>).mockResolvedValue(CORRUPT)
    await store.put(signedRecord("published"))
    const corrupt = (await resumeRotation(deps, (await store.get(OWNER))!)).record
    expect(corrupt).toMatchObject({ phase: "attention", attention: "corrupt" })
    world.balance = 1n
    expect(cancellable(corrupt, await landing(corrupt))).toBe(true)
    await expect(cancelRotation(deps, corrupt)).rejects.toMatchObject({
      code: "backupPasskey.notCancellable",
    })
    expect(await store.get(OWNER)).not.toBeNull()
    world.balance = 0n
    await cancelRotation(deps, corrupt)
    expect(await store.get(OWNER)).toBeNull()
  })

  it("recognizes a change that ran directly as installed, never corrupt", async () => {
    const { deps, store } = harness()
    ;(deps.fundability as ReturnType<typeof vi.fn>).mockResolvedValue("applied")
    for (const phase of ["signed", "published"] as const) {
      await store.put(signedRecord(phase))
      const result = await resumeRotation(deps, (await store.get(OWNER))!)
      expect(result.record.phase).toBe("rerooted")
      expect(deps.reroot).toHaveBeenCalled()
    }
  })

  it("waits on a change applied at latest only, and installs it once settled", async () => {
    const { deps, store } = harness()
    ;(deps.fundability as ReturnType<typeof vi.fn>).mockResolvedValue("applied-pending")
    await store.put(signedRecord("published"))
    const result = await resumeRotation(deps, (await store.get(OWNER))!)
    expect(result).toMatchObject({ wait: "applied-pending", record: { phase: "published" } })
    ;(deps.fundability as ReturnType<typeof vi.fn>).mockResolvedValue("applied")
    expect((await resumeRotation(deps, result.record)).record.phase).toBe("rerooted")
    expect(deps.fund).not.toHaveBeenCalled()
  })

  it("keeps checking a published record whose deposit was swept but not yet settled", async () => {
    const { deps, store, world } = harness()
    world.sweep = { index: "3", blockNumber: 60, blockHash: word(0x60), credited: 1400n }
    world.settled = false
    await store.put(signedRecord("published"))
    const result = await resumeRotation(deps, (await store.get(OWNER))!)
    expect(result).toMatchObject({ wait: "sweep", record: { phase: "published" } })
    world.settled = true
    expect((await resumeRotation(deps, result.record)).record.phase).toBe("rerooted")
    expect(deps.fund).not.toHaveBeenCalled()
  })

  it("finds a funding whose hash write was lost by the tracker's row, and never resends it", async () => {
    const { deps, store, world } = harness()
    world.rows.set("wdraw_backup_attempt-1", {
      phase: "l2_mined",
      l2TxHash: word(0x55),
      startTime: 1500,
      recipient: SIPA,
    })
    world.receipts.set(word(0x55), receipt(TxStatus.PROVEN))
    const seeded = unsentFunding({ session: "life-1" })
    await store.put(signedRecord("published", { fundings: [seeded] }))
    const result = await resumeRotation(deps, (await store.get(OWNER))!)
    expect(result.record.phase).toBe("funded")
    expect(result.record.fundings).toEqual([seeded])
    expect(deps.fund).not.toHaveBeenCalled()
  })

  it("treats a deposit address holding settled money as funded, and an empty one as not", async () => {
    const { deps, store, world } = harness()
    world.balance = 1400n
    await store.put(signedRecord("published"))
    expect((await resumeRotation(deps, (await store.get(OWNER))!)).record.phase).toBe("funded")
    world.balance = 0n
    await store.put(signedRecord("published"))
    expect((await resumeRotation(deps, (await store.get(OWNER))!)).record.phase).toBe("published")
  })

  it("returns a change judged funded by less than its funding to published", async () => {
    const { deps, store } = harness({ balance: FLOOR - 1n })
    await store.put(signedRecord("funded", { plan: DEPOSITING }))
    expect((await resumeRotation(deps, (await store.get(OWNER))!)).record.phase).toBe("published")
  })

  it("judges a change funded once its funding's floor is settled at the deposit address", async () => {
    const { deps, store } = harness({ balance: FLOOR })
    for (const phase of ["published", "funded"] as const) {
      await store.put(signedRecord(phase, { plan: DEPOSITING }))
      expect((await resumeRotation(deps, (await store.get(OWNER))!)).record.phase).toBe("funded")
    }
    expect(deps.fund).not.toHaveBeenCalled()
  })

  it("ends a change that cannot run over less than its funding, and strands one over that not yet settled", async () => {
    for (const [verdict, stop] of [
      ["superseded", "created"],
      ["conflict", "conflict"],
    ] as const) {
      const { deps, store } = harness({ balance: FLOOR - 1n })
      const fundability = deps.fundability as ReturnType<typeof vi.fn>
      if (verdict === "conflict") {
        fundability.mockRejectedValue(new BackupSetConflictError("keys", [], []))
      } else {
        fundability.mockResolvedValue(verdict)
      }
      await store.put(signedRecord("published", { plan: DEPOSITING }))
      expect((await resumeRotation(deps, (await store.get(OWNER))!)).record.phase).toBe(stop)
      balances(deps, FLOOR, 0n)
      await store.put(signedRecord("published", { plan: DEPOSITING }))
      const parked = (await resumeRotation(deps, (await store.get(OWNER))!)).record
      expect(parked).toMatchObject({
        phase: "attention",
        attention: "stranded",
        suspended: "published",
      })
      expect(parked.rotation?.sharedSecretSalt).toBe(storedRotation().sharedSecretSalt)
    }
  })

  it("returns a stranded attempt to the funding decision once its send died with nothing landed", async () => {
    const { deps, store, world, operations, payOp, fundingsNow, landing } = harness()
    ;(deps.fundability as ReturnType<typeof vi.fn>).mockResolvedValue("superseded")
    await payOp(funding(), word(30))
    await store.put(signedRecord("funded", { fundings: [funding()] }))
    const parked = (await resumeRotation(deps, (await store.get(OWNER))!)).record
    expect(parked).toMatchObject({ phase: "attention", attention: "stranded", suspended: "funded" })
    expect(cancellable(parked, await landing(parked))).toBe(false)
    // The settle Task fails the send, and the chain passes its expiry without it.
    await operations.resolveSent(deps.node)
    world.finalizedAt = 100
    const restarted = (await resumeRotation(deps, parked)).record
    expect(restarted).toMatchObject({
      phase: "created",
      attention: undefined,
      suspended: undefined,
    })
    expect((await fundingsNow(restarted.fundings))[0]?.state).toBe("dead")
    expect(cancellable(restarted, await landing(restarted))).toBe(true)
  })

  it("strands a funded record whose signed change can no longer run, keeping the salt", async () => {
    const { deps, store, landing } = harness()
    ;(deps.fundability as ReturnType<typeof vi.fn>).mockRejectedValue(
      new BackupSetConflictError("keys", [], []),
    )
    await store.put(signedRecord("funded", { fundings: [funding()] }))
    const parked = (await resumeRotation(deps, (await store.get(OWNER))!)).record
    expect(parked).toMatchObject({ phase: "attention", attention: "stranded", suspended: "funded" })
    expect(parked.rotation?.sharedSecretSalt).toBe(storedRotation().sharedSecretSalt)
    expect(cancellable(parked, await landing(parked))).toBe(false)
    expect(deps.fund).not.toHaveBeenCalled()
  })

  it("marks a published record whose signed change can no longer run a conflict, unless money sits at its deposit address", async () => {
    const { deps, store, landing } = harness()
    ;(deps.fundability as ReturnType<typeof vi.fn>).mockRejectedValue(
      new BackupSetConflictError("keys", [], []),
    )
    await store.put(signedRecord("published", { publish: { count: 3, history: [] } }))
    const result = await resumeRotation(deps, (await store.get(OWNER))!)
    expect(result.wait).toBeUndefined()
    expect(result.record).toMatchObject({ phase: "conflict", attention: undefined })
    expect(await store.get(OWNER)).toEqual(result.record)
    expect(cancellable(result.record, await landing(result.record))).toBe(true)
    balances(deps, 5n, 0n)
    await store.put(signedRecord("published"))
    const parked = (await resumeRotation(deps, (await store.get(OWNER))!)).record
    expect(parked).toMatchObject({
      phase: "attention",
      attention: "stranded",
      suspended: "published",
    })
    expect(parked.rotation?.sharedSecretSalt).toBe(storedRotation().sharedSecretSalt)
  })

  it("strands a superseded signed change whose deposit address holds money, keeping the salt", async () => {
    const { deps, store, landing } = harness({ balance: 5n })
    ;(deps.fundability as ReturnType<typeof vi.fn>).mockResolvedValue("superseded")
    await store.put(signedRecord("signed"))
    const parked = (await resumeRotation(deps, (await store.get(OWNER))!)).record
    expect(parked).toMatchObject({ phase: "attention", attention: "stranded", suspended: "signed" })
    expect(parked.rotation?.sharedSecretSalt).toBe(storedRotation().sharedSecretSalt)
    expect(await store.get(OWNER)).toEqual(parked)
    expect(cancellable(parked, await landing(parked))).toBe(false)
  })

  it("keeps the salt when money reaches the deposit address between a stranded release and its re-read", async () => {
    const { deps, store } = harness({ balance: 5n })
    ;(deps.fundability as ReturnType<typeof vi.fn>).mockResolvedValue("superseded")
    ;(deps.l1.sipaBalance as ReturnType<typeof vi.fn>).mockResolvedValueOnce(0n)
    await store.put(signedRecord("attention", { attention: "stranded", suspended: "signed" }))
    const parked = (await resumeRotation(deps, (await store.get(OWNER))!)).record
    expect(parked).toMatchObject({ phase: "attention", attention: "stranded", suspended: "signed" })
    expect(parked.rotation?.sharedSecretSalt).toBe(storedRotation().sharedSecretSalt)
    expect(await store.get(OWNER)).toEqual(parked)
  })

  it("strands a superseded change over money at its deposit address not yet settled, on resume and at publish", async () => {
    for (const step of [resumeRotation, publishRotation]) {
      const { deps, store } = harness()
      balances(deps, 5n, 0n)
      ;(deps.fundability as ReturnType<typeof vi.fn>).mockResolvedValue("superseded")
      await store.put(signedRecord("signed"))
      const parked = (await step(deps, (await store.get(OWNER))!)).record
      expect(parked).toMatchObject({
        phase: "attention",
        attention: "stranded",
        suspended: "signed",
      })
      expect(parked.rotation?.sharedSecretSalt).toBe(storedRotation().sharedSecretSalt)
    }
  })

  it("installs a signed change that ran directly while its route stayed parked", async () => {
    const { deps, store } = harness()
    ;(deps.route as ReturnType<typeof vi.fn>).mockResolvedValue("route")
    ;(deps.fundability as ReturnType<typeof vi.fn>).mockResolvedValue("applied")
    await store.put(signedRecord("attention", { attention: "route", suspended: "signed" }))
    const result = await resumeRotation(deps, (await store.get(OWNER))!)
    expect(result.record).toMatchObject({ phase: "rerooted" })
    expect([result.record.attention, result.record.suspended]).toEqual([undefined, undefined])
    expect(deps.reroot).toHaveBeenCalledTimes(1)
    expect(deps.publish).not.toHaveBeenCalled()
  })

  it("keeps a stranded report over a dead route, so the money's salt cannot be cancelled away", async () => {
    const { deps, store, landing } = harness({ balance: 5n })
    ;(deps.fundability as ReturnType<typeof vi.fn>).mockResolvedValue("superseded")
    ;(deps.route as ReturnType<typeof vi.fn>).mockResolvedValue("route")
    await store.put(signedRecord("signed"))
    const parked = (await resumeRotation(deps, (await store.get(OWNER))!)).record
    expect(parked).toMatchObject({ phase: "attention", attention: "stranded", suspended: "signed" })
    expect(cancellable(parked, await landing(parked))).toBe(false)
    await expect(cancelRotation(deps, parked)).rejects.toMatchObject({
      code: "backupPasskey.notCancellable",
    })
    expect((await store.get(OWNER))?.rotation?.sharedSecretSalt).toBe(
      storedRotation().sharedSecretSalt,
    )
  })

  it("reads the deposit address for a plan that credits nothing, and strands money found there", async () => {
    const { deps, store } = harness({ balance: 5n })
    ;(deps.fundability as ReturnType<typeof vi.fn>).mockResolvedValue("superseded")
    await store.put(signedRecord("signed", { plan: { ...PLAN, credited: "0" } }))
    const parked = (await resumeRotation(deps, (await store.get(OWNER))!)).record
    expect(parked).toMatchObject({ phase: "attention", attention: "stranded", suspended: "signed" })
    expect(parked.rotation?.sharedSecretSalt).toBe(storedRotation().sharedSecretSalt)
  })

  it("keeps a record funded, with no second send, while the settle Task fails its funding before the expiry", async () => {
    const { deps, store, world, operations, payOp, fundingsNow } = harness()
    const sent = funding({ expiresAtMs: 5000 })
    world.receipts.set(word(30), receipt(TxStatus.PENDING))
    await payOp(sent, word(30))
    await store.put(signedRecord("funded", { fundings: [sent] }))
    expect((await resumeRotation(deps, (await store.get(OWNER))!)).record.phase).toBe("funded")
    // The node no longer holds it, and the settle Task takes that word.
    world.receipts.delete(word(30))
    await operations.resolveSent(deps.node)
    const kept = await resumeRotation(deps, (await store.get(OWNER))!)
    expect(kept).toMatchObject({ wait: "sweep", record: { phase: "funded" } })
    expect((await fundingsNow(kept.record.fundings))[0]?.state).toBe("pending")
    await expect(fundRotation(deps, { ...kept.record, phase: "published" })).rejects.toThrow(
      // eslint-disable-next-line no-restricted-syntax -- ZKM-1712
      "may still land",
    )
    expect(deps.fund).not.toHaveBeenCalled()
  })

  it("returns a funded record to published once the chain passed its funding's expiry without it", async () => {
    const { deps, store, world, operations, payOp } = harness()
    const sent = funding({ expiresAtMs: 5000 })
    await payOp(sent, word(30))
    await operations.resolveSent(deps.node)
    await store.put(signedRecord("funded", { fundings: [sent] }))
    // Past the expiry on the wallet's clock, not yet on the finalized tip.
    world.clock.t = 5001
    expect((await resumeRotation(deps, (await store.get(OWNER))!)).record.phase).toBe("funded")
    world.finalizedAt = 5001
    const back = (await resumeRotation(deps, (await store.get(OWNER))!)).record
    expect(back.phase).toBe("published")
    expect(back.fundings[0]?.outcome).toBe("dead")
  })

  it("returns a funded record to published once its funding reverted in a finalized block, and not before", async () => {
    const { deps, store, world, payOp } = harness()
    const sent = funding({ expiresAtMs: 5000 })
    // Its flow failed it with its hash.
    await payOp(sent, word(30), { type: "failed", at: 6 })
    world.receipts.set(word(30), receipt(TxStatus.PROVEN, true))
    await store.put(signedRecord("funded", { fundings: [sent] }))
    expect((await resumeRotation(deps, (await store.get(OWNER))!)).record.phase).toBe("funded")
    world.receipts.set(word(30), receipt(TxStatus.FINALIZED, true))
    const back = (await resumeRotation(deps, (await store.get(OWNER))!)).record
    expect(back.phase).toBe("published")
    expect(back.fundings[0]?.outcome).toBe("reverted")
  })

  it("keeps a record funded while its final funding awaits the sweep: no second send, no restart", async () => {
    const { deps, store, world, payOp, landing } = harness()
    world.receipts.set(word(30), receipt(TxStatus.FINALIZED))
    await payOp(funding(), word(30))
    await store.put(signedRecord("funded", { fundings: [funding()] }))
    const kept = await resumeRotation(deps, (await store.get(OWNER))!)
    expect(kept).toMatchObject({ wait: "sweep", record: { phase: "funded" } })
    expect(kept.record.fundings[0]?.outcome).toBe("mined")
    expect(cancellable(kept.record, await landing(kept.record))).toBe(false)
    await expect(fundRotation(deps, { ...kept.record, phase: "published" })).rejects.toThrow(
      // eslint-disable-next-line no-restricted-syntax -- ZKM-1712
      "may still land",
    )
    ;(deps.fundability as ReturnType<typeof vi.fn>).mockResolvedValue("superseded")
    const parked = (await resumeRotation(deps, kept.record)).record
    expect(parked).toMatchObject({ phase: "attention", attention: "stranded", suspended: "funded" })
    expect(parked.rotation?.sipa).toBe(SIPA)
    expect(deps.fund).not.toHaveBeenCalled()
  })

  it("keeps a funding sent while a resume was still reading", async () => {
    const { deps, store, fundingsNow } = harness()
    await store.put(signedRecord("published"))
    const record = (await store.get(OWNER))!
    let release!: () => void
    const gate = new Promise<void>((r) => (release = r))
    ;(deps.verify as ReturnType<typeof vi.fn>).mockImplementationOnce(async () => {
      await gate
      return VERIFIED
    })
    const resumed = resumeRotation(deps, record)
    const sent = (await fundRotation(deps, record)).record
    expect(sent.phase).toBe("funded")
    expect(await fundingsNow(sent.fundings)).toMatchObject([{ txHash: word(0x101) }])
    release()
    const after = (await resumed).record
    expect(after.phase).toBe("funded")
    expect(await fundingsNow(after.fundings)).toMatchObject([
      { txHash: word(0x101), state: "pending" },
    ])
    expect(deps.fund).toHaveBeenCalledTimes(1)
  })

  it("waits on a funding seeded while a resume was still reading, and restarts nothing", async () => {
    const { deps, store, world, asFund, fundingsNow } = harness()
    await store.put(signedRecord("published"))
    const record = (await store.get(OWNER))!
    ;(deps.fundability as ReturnType<typeof vi.fn>)
      .mockResolvedValueOnce("fundable")
      .mockResolvedValue("superseded")
    let releaseVerify!: () => void
    const verifying = new Promise<void>((r) => (releaseVerify = r))
    ;(deps.verify as ReturnType<typeof vi.fn>).mockImplementationOnce(async () => {
      await verifying
      return VERIFIED
    })
    let releaseSend!: () => void
    const sending = new Promise<void>((r) => (releaseSend = r))
    ;(deps.fund as ReturnType<typeof vi.fn>).mockImplementationOnce(
      asFund(async (onTxHash) => {
        await sending
        world.receipts.set(word(0x201), receipt(TxStatus.PENDING))
        await onTxHash(word(0x201), { expiresAtMs: 5000 })
      }),
    )
    const resumed = resumeRotation(deps, record)
    const funded = fundRotation(deps, record)
    await new Promise((r) => setTimeout(r, 0))
    releaseVerify()
    const paused = await resumed
    expect(paused).toMatchObject({ wait: "burn", record: { phase: "published" } })
    expect(paused.record.rotation).toBeDefined()
    releaseSend()
    const sent = (await funded).record
    expect(sent.phase).toBe("funded")
    expect(await fundingsNow(sent.fundings)).toMatchObject([{ txHash: word(0x201) }])
    expect(sent.rotation).toBeDefined()
  })

  it("never promotes a published record on a hash whose send was aborted", async () => {
    const { deps, store, landing } = harness()
    await store.put(signedRecord("published", { fundings: [unsentFunding()] }))
    const result = await resumeRotation(deps, (await store.get(OWNER))!)
    expect(result).toMatchObject({ wait: "funding", record: { phase: "published" } })
    expect(cancellable(result.record, await landing(result.record))).toBe(true)
  })

  it("takes a hash from the tracker's row with no expiry: only a receipt ends that funding", async () => {
    const { deps, store, world, landing } = harness()
    world.rows.set("wdraw_backup_attempt-1", {
      phase: "l2_submitted",
      l2TxHash: word(0x55),
      startTime: 1500,
      recipient: SIPA,
    })
    const seeded = unsentFunding({ session: "life-1" })
    await store.put(signedRecord("published", { fundings: [seeded] }))
    world.finalizedAt = 5 + 2 * 86_400_000
    const adopted = (await resumeRotation(deps, (await store.get(OWNER))!)).record
    expect(adopted.fundings).toEqual([seeded])
    expect(adopted.phase).toBe("funded")
    expect(cancellable(adopted, await landing(adopted))).toBe(false)
    world.receipts.set(word(0x55), receipt(TxStatus.FINALIZED))
    expect((await resumeRotation(deps, adopted)).record.fundings[0]?.outcome).toBe("mined")
  })

  it("waits on a send this life of the wallet seeded before its row exists", async () => {
    const { deps, store, fundingsNow } = harness()
    await store.put(signedRecord("published", { fundings: [unsentFunding({ session: "life-1" })] }))
    const result = await resumeRotation(deps, (await store.get(OWNER))!)
    expect(result).toMatchObject({ wait: "burn", record: { phase: "published" } })
    expect((await fundingsNow(result.record.fundings))[0]?.state).toBe("pending")
  })

  it("ends a send another life of the wallet seeded with no row, whatever the clock says", async () => {
    const { deps, store, world, fundingsNow } = harness()
    world.clock.t = 5000
    await store.put(signedRecord("published", { fundings: [unsentFunding({ session: "life-0" })] }))
    const result = await resumeRotation(deps, (await store.get(OWNER))!)
    expect(result.wait).not.toBe("burn")
    expect((await fundingsNow(result.record.fundings))[0]?.state).toBe("never-sent")
    expect(result.record.fundings[0]).not.toHaveProperty("session")
  })

  it("returns to the pay over a send whose expiry was saved but whose hash reached neither its row nor its Operation", async () => {
    const { deps, store, world, operations, fundingsNow, landing } = harness()
    // The tab closed between the entry's expiry and the row's stamp, so the node never took the
    // send, and the next life's boot sweep failed its proven Operation with no hash.
    const lost = funding({ session: "life-0" })
    await operations.begin({ operationId: lost.operationId, flow: "withdraw", summary: "" })
    await operations.apply(lost.operationId, { type: "proving", at: world.clock.t })
    operations.release(lost.operationId)
    await operations.sweep(world.clock.t)
    await store.put(signedRecord("funded", { fundings: [lost] }))
    expect((await fundingsNow([lost]))[0]?.state).toBe("pending")
    const result = (await resumeRotation(deps, (await store.get(OWNER))!)).record
    expect(result.phase).toBe("published")
    expect((await fundingsNow(result.fundings))[0]?.state).toBe("never-sent")
    expect(cancellable(result, await landing(result))).toBe(true)
  })

  it("judges a settled pay whose Operation was swept by its row's hash, with no mined saved", async () => {
    const { deps, store, world, operations, payOp, fundingsNow } = harness()
    const settled = funding({ session: "life-0" })
    await payOp(settled, word(0x55), { type: "settled", at: world.clock.t })
    world.rows.set("wdraw_backup_attempt-1", {
      phase: "l2_mined",
      l2TxHash: word(0x55),
      startTime: 1500,
      recipient: SIPA,
    })
    // Ended past retention: the boot sweep removes it.
    await operations.sweep(0, world.clock.t + 31 * 86_400_000)
    await store.put(signedRecord("funded", { fundings: [settled] }))
    expect((await fundingsNow([settled]))[0]).toMatchObject({ state: "pending" })
    expect((await fundingsNow([settled]))[0]).not.toHaveProperty("txHash")
    world.receipts.set(word(0x55), receipt(TxStatus.FINALIZED))
    const result = (await resumeRotation(deps, (await store.get(OWNER))!)).record
    expect(result.fundings[0]?.outcome).toBe("mined")
  })

  it("keeps the salt and parks a finished record whose late funding is final after the sweep", async () => {
    const { deps, store, world, payOp } = harness()
    const late = funding({ attemptId: "attempt-2", operationId: "withdraw-attempt-2" })
    await payOp(late, word(30))
    await store.put(
      finish(
        signedRecord("done", {
          sweep: { index: "3", blockHash: word(0x60), credited: "1400" },
          fundings: [funding({ outcome: "swept" }), late],
        }),
      ),
    )
    expect((await store.get(OWNER))?.rotation?.sharedSecretSalt).toBe(word(9))
    world.receipts.set(word(30), receipt(TxStatus.FINALIZED))
    const parked = (await resumeRotation(deps, (await store.get(OWNER))!)).record
    expect(parked).toMatchObject({ phase: "attention", attention: "stranded", suspended: "done" })
    expect(parked.fundings[1]?.outcome).toBe("mined")
    expect(parked.rotation?.sharedSecretSalt).toBe(word(9))
    expect(await resumeRotation(deps, parked)).toEqual({ record: parked })
  })

  it("waits on a row this tab seeded, and ends one seeded before it became active", async () => {
    const { deps, store, world, fundingsNow, landing } = harness()
    const row = (startTime: number): FundingRow => ({
      phase: "submitting",
      startTime,
      recipient: SIPA,
    })
    world.rows.set("wdraw_backup_attempt-1", row(1500))
    await store.put(signedRecord("published", { fundings: [unsentFunding({ session: "life-0" })] }))
    expect(await resumeRotation(deps, (await store.get(OWNER))!)).toMatchObject({ wait: "burn" })
    world.rows.set("wdraw_backup_attempt-1", row(500))
    const ended = (await resumeRotation(deps, (await store.get(OWNER))!)).record
    expect((await fundingsNow(ended.fundings))[0]?.state).toBe("never-sent")
    expect(cancellable(ended, await landing(ended))).toBe(true)
  })

  it("marks a row whose recipient is not the deposit address corrupt", async () => {
    const { deps, store, world } = harness()
    world.rows.set("wdraw_backup_attempt-1", {
      phase: "l2_mined",
      l2TxHash: word(0x55),
      startTime: 1500,
      recipient: "0x9999",
    })
    await store.put(signedRecord("funded", { fundings: [funding()] }))
    expect((await resumeRotation(deps, (await store.get(OWNER))!)).record).toMatchObject({
      attention: "corrupt",
    })
    expect(deps.fund).not.toHaveBeenCalled()
  })
})
