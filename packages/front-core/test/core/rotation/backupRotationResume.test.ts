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
    const { deps, store, world } = harness()
    ;(deps.verify as ReturnType<typeof vi.fn>).mockResolvedValue(CORRUPT)
    await store.put(signedRecord("published"))
    const corrupt = (await resumeRotation(deps, (await store.get(OWNER))!)).record
    expect(corrupt).toMatchObject({ phase: "attention", attention: "corrupt" })
    world.balance = 1n
    expect(cancellable(corrupt)).toBe(true)
    await expect(cancelRotation(deps, corrupt)).rejects.toMatchObject({ code: "not-cancellable" })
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
    await store.put(
      signedRecord("published", {
        fundings: [funding({ txHash: undefined, expiresAtMs: undefined })],
      }),
    )
    const result = await resumeRotation(deps, (await store.get(OWNER))!)
    expect(result.record).toMatchObject({
      phase: "funded",
      fundings: [{ txHash: word(0x55), outcome: "pending" }],
    })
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
    const { deps, store, world } = harness()
    ;(deps.fundability as ReturnType<typeof vi.fn>).mockResolvedValue("superseded")
    await store.put(signedRecord("funded", { fundings: [funding()] }))
    const parked = (await resumeRotation(deps, (await store.get(OWNER))!)).record
    expect(parked).toMatchObject({ phase: "attention", attention: "stranded", suspended: "funded" })
    expect(cancellable(parked)).toBe(false)
    world.finalizedAt = 100
    const restarted = (await resumeRotation(deps, parked)).record
    expect(restarted).toMatchObject({
      phase: "created",
      attention: undefined,
      suspended: undefined,
    })
    expect(restarted.fundings[0]?.outcome).toBe("dead")
    expect(cancellable(restarted)).toBe(true)
  })

  it("strands a funded record whose signed change can no longer run, keeping the salt", async () => {
    const { deps, store } = harness()
    ;(deps.fundability as ReturnType<typeof vi.fn>).mockRejectedValue(
      new BackupSetConflictError("keys", [], []),
    )
    await store.put(signedRecord("funded", { fundings: [funding()] }))
    const parked = (await resumeRotation(deps, (await store.get(OWNER))!)).record
    expect(parked).toMatchObject({ phase: "attention", attention: "stranded", suspended: "funded" })
    expect(parked.rotation?.sharedSecretSalt).toBe(storedRotation().sharedSecretSalt)
    expect(cancellable(parked)).toBe(false)
    expect(deps.fund).not.toHaveBeenCalled()
  })

  it("marks a published record whose signed change can no longer run a conflict, unless money sits at its deposit address", async () => {
    const { deps, store } = harness()
    ;(deps.fundability as ReturnType<typeof vi.fn>).mockRejectedValue(
      new BackupSetConflictError("keys", [], []),
    )
    await store.put(signedRecord("published", { publish: { count: 3, history: [] } }))
    const result = await resumeRotation(deps, (await store.get(OWNER))!)
    expect(result.wait).toBeUndefined()
    expect(result.record).toMatchObject({ phase: "conflict", attention: undefined })
    expect(await store.get(OWNER)).toEqual(result.record)
    expect(cancellable(result.record)).toBe(true)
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
    const { deps, store } = harness({ balance: 5n })
    ;(deps.fundability as ReturnType<typeof vi.fn>).mockResolvedValue("superseded")
    await store.put(signedRecord("signed"))
    const parked = (await resumeRotation(deps, (await store.get(OWNER))!)).record
    expect(parked).toMatchObject({ phase: "attention", attention: "stranded", suspended: "signed" })
    expect(parked.rotation?.sharedSecretSalt).toBe(storedRotation().sharedSecretSalt)
    expect(await store.get(OWNER)).toEqual(parked)
    expect(cancellable(parked)).toBe(false)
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
    const { deps, store } = harness({ balance: 5n })
    ;(deps.fundability as ReturnType<typeof vi.fn>).mockResolvedValue("superseded")
    ;(deps.route as ReturnType<typeof vi.fn>).mockResolvedValue("route")
    await store.put(signedRecord("signed"))
    const parked = (await resumeRotation(deps, (await store.get(OWNER))!)).record
    expect(parked).toMatchObject({ phase: "attention", attention: "stranded", suspended: "signed" })
    expect(cancellable(parked)).toBe(false)
    await expect(cancelRotation(deps, parked)).rejects.toMatchObject({ code: "not-cancellable" })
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

  it("returns a funded record to published once its funding is dead, and not before", async () => {
    const { deps, store, world } = harness()
    await store.put(signedRecord("funded", { fundings: [funding({ expiresAtMs: 5000 })] }))
    world.clock.t = 5001
    world.finalizedAt = 4999
    expect((await resumeRotation(deps, (await store.get(OWNER))!)).record.phase).toBe("funded")
    world.finalizedAt = 5001
    const back = (await resumeRotation(deps, (await store.get(OWNER))!)).record
    expect(back.phase).toBe("published")
    expect(back.fundings[0]?.outcome).toBe("dead")
  })

  it("keeps a record funded while its final funding awaits the sweep: no second send, no restart", async () => {
    const { deps, store, world } = harness()
    world.receipts.set(word(30), receipt(TxStatus.FINALIZED))
    await store.put(signedRecord("funded", { fundings: [funding()] }))
    const kept = await resumeRotation(deps, (await store.get(OWNER))!)
    expect(kept).toMatchObject({ wait: "sweep", record: { phase: "funded" } })
    expect(kept.record.fundings[0]?.outcome).toBe("mined")
    expect(cancellable(kept.record)).toBe(false)
    await expect(fundRotation(deps, { ...kept.record, phase: "published" })).rejects.toThrow(
      "may still land",
    )
    ;(deps.fundability as ReturnType<typeof vi.fn>).mockResolvedValue("superseded")
    const parked = (await resumeRotation(deps, kept.record)).record
    expect(parked).toMatchObject({ phase: "attention", attention: "stranded", suspended: "funded" })
    expect(parked.rotation?.sipa).toBe(SIPA)
    expect(deps.fund).not.toHaveBeenCalled()
  })

  it("keeps a funding sent while a resume was still reading", async () => {
    const { deps, store } = harness()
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
    expect(sent).toMatchObject({ phase: "funded", fundings: [{ txHash: word(0x101) }] })
    release()
    expect((await resumed).record).toMatchObject({
      phase: "funded",
      fundings: [{ txHash: word(0x101), outcome: "pending" }],
    })
    expect(deps.fund).toHaveBeenCalledTimes(1)
  })

  it("waits on a funding seeded while a resume was still reading, and restarts nothing", async () => {
    const { deps, store, world } = harness()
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
    ;(deps.fund as ReturnType<typeof vi.fn>).mockImplementationOnce(async (_r, _f, onTxHash) => {
      await sending
      world.receipts.set(word(0x201), receipt(TxStatus.PENDING))
      await onTxHash(word(0x201), { expiresAtMs: 5000 })
    })
    const resumed = resumeRotation(deps, record)
    const funded = fundRotation(deps, record)
    await new Promise((r) => setTimeout(r, 0))
    releaseVerify()
    const paused = await resumed
    expect(paused).toMatchObject({ wait: "burn", record: { phase: "published" } })
    expect(paused.record.rotation).toBeDefined()
    releaseSend()
    const sent = (await funded).record
    expect(sent).toMatchObject({ phase: "funded", fundings: [{ txHash: word(0x201) }] })
    expect(sent.rotation).toBeDefined()
  })

  it("never promotes a published record on a hash whose send was aborted", async () => {
    const { deps, store } = harness()
    await store.put(signedRecord("published", { fundings: [funding({ outcome: "never-sent" })] }))
    const result = await resumeRotation(deps, (await store.get(OWNER))!)
    expect(result).toMatchObject({ wait: "funding", record: { phase: "published" } })
    expect(cancellable(result.record)).toBe(true)
  })

  it("takes a hash from the tracker's row with no expiry: only a receipt ends that funding", async () => {
    const { deps, store, world } = harness()
    world.rows.set("wdraw_backup_attempt-1", {
      phase: "l2_submitted",
      l2TxHash: word(0x55),
      startTime: 1500,
      recipient: SIPA,
    })
    await store.put(
      signedRecord("published", {
        fundings: [funding({ txHash: undefined, expiresAtMs: undefined })],
      }),
    )
    world.finalizedAt = 5 + 2 * 86_400_000
    const adopted = (await resumeRotation(deps, (await store.get(OWNER))!)).record
    expect(adopted.fundings[0]).toMatchObject({ txHash: word(0x55), outcome: "pending" })
    expect(adopted.fundings[0]?.expiresAtMs).toBeUndefined()
    expect(adopted.phase).toBe("funded")
    expect(cancellable(adopted)).toBe(false)
    world.receipts.set(word(0x55), receipt(TxStatus.FINALIZED))
    expect((await resumeRotation(deps, adopted)).record.fundings[0]?.outcome).toBe("mined")
  })

  it("waits on a send this life of the wallet seeded before its row exists", async () => {
    const { deps, store } = harness()
    await store.put(
      signedRecord("published", {
        fundings: [funding({ txHash: undefined, expiresAtMs: undefined })],
      }),
    )
    const result = await resumeRotation(deps, (await store.get(OWNER))!)
    expect(result).toMatchObject({ wait: "burn", record: { phase: "published" } })
    expect(result.record.fundings[0]?.outcome).toBe("pending")
  })

  it("ends a send another life of the wallet seeded with no row, whatever the clock says", async () => {
    const { deps, store } = harness()
    await store.put(
      signedRecord("published", {
        fundings: [
          funding({ session: "life-0", sentAt: 5000, txHash: undefined, expiresAtMs: undefined }),
        ],
      }),
    )
    const result = await resumeRotation(deps, (await store.get(OWNER))!)
    expect(result.wait).not.toBe("burn")
    expect(result.record.fundings[0]?.outcome).toBe("never-sent")
  })

  it("keeps the salt and parks a finished record whose late funding is final after the sweep", async () => {
    const { deps, store, world } = harness()
    await store.put(
      finish(
        signedRecord("done", {
          sweep: { index: "3", blockHash: word(0x60), credited: "1400" },
          fundings: [funding({ outcome: "swept" }), funding({ attemptId: "attempt-2" })],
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
    const { deps, store, world } = harness()
    const row = (startTime: number): FundingRow => ({
      phase: "submitting",
      startTime,
      recipient: SIPA,
    })
    world.rows.set("wdraw_backup_attempt-1", row(1500))
    await store.put(
      signedRecord("published", {
        fundings: [funding({ session: "life-0", txHash: undefined, expiresAtMs: undefined })],
      }),
    )
    expect(await resumeRotation(deps, (await store.get(OWNER))!)).toMatchObject({ wait: "burn" })
    world.rows.set("wdraw_backup_attempt-1", row(500))
    const ended = (await resumeRotation(deps, (await store.get(OWNER))!)).record
    expect(ended.fundings[0]?.outcome).toBe("never-sent")
    expect(cancellable(ended)).toBe(true)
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
