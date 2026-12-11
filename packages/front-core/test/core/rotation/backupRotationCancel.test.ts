import { describe, expect, it, vi } from "vitest"
import {
  cancelRotation,
  finishRotation,
  resumeRotation,
} from "../../../src/core/rotation/backupRotationFlow"
import { cancellable, fundingInFlight } from "../../../src/engine/backup/rotationTransition"
import {
  fundingLocalId,
  type BackupFundingOutcome,
  type BackupRotationRecord,
} from "../../../src/engine/backup/backupRotations"
import { operationIndex } from "../../../src/engine/operations/operations"
import { WalletError } from "../../../src/engine/errors"
import { loadRecords } from "../../../src/engine/store/persistentStore"
import { BACKUP_ROTATION_KEY } from "../../../src/storageMigrations/backupRotations"
import {
  addr,
  funding,
  OWNER,
  rotationRecord,
  SIPA,
  signedRecord,
  storedRotation,
  unsentFunding,
  word,
} from "../../__test-helpers__/backupRotation"
import { balances, CORRUPT, DEPOSITING, FLOOR, harness, reopen } from "./rotationFlowHarness"

describe("cancelling", () => {
  it("drops created, signed, a published attempt with no funding that can land, a conflict and a parked route", async () => {
    const { deps, store, landing, payOp } = harness()
    const attempt = (n: number, outcome?: BackupFundingOutcome) =>
      unsentFunding({
        attemptId: `attempt-${n}`,
        localId: fundingLocalId(`attempt-${n}`),
        operationId: `withdraw-attempt-${n}`,
        ...(outcome && { outcome }),
      })
    await payOp(attempt(1), word(30), { type: "failed", at: 6, cause: "dropped" })
    await payOp(attempt(2), word(31), { type: "failed", at: 6 })
    for (const record of [
      rotationRecord(),
      signedRecord("signed"),
      signedRecord("published", { fundings: [attempt(3)] }),
      signedRecord("published", { fundings: [attempt(1, "dead"), attempt(2, "reverted")] }),
      signedRecord("conflict"),
      signedRecord("attention", { attention: "route", suspended: "signed" }),
    ]) {
      await store.put(record)
      expect(cancellable(record, await landing(record))).toBe(true)
      await cancelRotation(deps, record)
      expect(await store.get(OWNER)).toBeNull()
    }
  })

  it("keeps the backup key of an approved attempt it drops, and none of an unapproved or kept one", async () => {
    const { deps, store, cancelledApprovals } = harness()
    const keys = async () => (await loadRecords(cancelledApprovals.view)).flatMap((r) => r.keys)
    const unapproved = rotationRecord()
    await store.put(unapproved)
    await cancelRotation(deps, unapproved)
    expect(await keys()).toEqual([])

    const kept = signedRecord("funded", { fundings: [funding()] })
    await store.put(kept)
    await expect(cancelRotation(deps, kept)).rejects.toMatchObject({
      code: "backupPasskey.fundingOpen",
    })
    expect(await keys()).toEqual([])

    await store.remove(OWNER)
    const published = signedRecord("published")
    await store.put(published)
    await cancelRotation(deps, published)
    expect(await store.get(OWNER)).toBeNull()
    expect(await loadRecords(cancelledApprovals.view)).toEqual([
      { owner: OWNER.toLowerCase(), keys: [published.backup.pubkeyHex] },
    ])
  })

  it("never drops an attempt whose funding may still land, read as it is removed", async () => {
    const { deps, store, landing } = harness()
    const stale = signedRecord("published")
    await store.put(signedRecord("funded", { fundings: [funding()] }))
    const funded = signedRecord("funded", { fundings: [funding()] })
    expect(cancellable(funded, await landing(funded))).toBe(false)
    await expect(cancelRotation(deps, stale)).rejects.toMatchObject({
      code: "backupPasskey.fundingOpen",
    })
    expect(await store.get(OWNER)).not.toBeNull()
  })

  it("keeps a route park over a signed change while its deposit address holds money", async () => {
    const { deps, store, landing } = harness({ balance: 1400n })
    ;(deps.route as ReturnType<typeof vi.fn>).mockResolvedValue("route")
    await store.put(signedRecord("signed"))
    const parked = (await resumeRotation(deps, (await store.get(OWNER))!)).record
    expect(parked).toMatchObject({ phase: "attention", attention: "route", suspended: "signed" })
    expect(cancellable(parked, await landing(parked))).toBe(true)
    await expect(cancelRotation(deps, parked)).rejects.toMatchObject({
      code: "backupPasskey.notCancellable",
    })
    expect((await store.get(OWNER))?.rotation?.sharedSecretSalt).toBe(
      storedRotation().sharedSecretSalt,
    )
  })

  it("drops a change over less than its funding at the deposit address, and keeps one over that", async () => {
    const { deps, store, world, landing } = harness({ balance: FLOOR - 1n })
    for (const record of [
      signedRecord("signed", { plan: DEPOSITING }),
      signedRecord("published", { plan: DEPOSITING }),
      signedRecord("conflict", { plan: DEPOSITING }),
      signedRecord("attention", { attention: "route", suspended: "published", plan: DEPOSITING }),
    ]) {
      await store.put(record)
      await cancelRotation(deps, record)
      expect(await store.get(OWNER)).toBeNull()
    }
    world.balance = FLOOR
    const record = signedRecord("signed", { plan: DEPOSITING })
    await store.put(record)
    expect(cancellable(record, await landing(record))).toBe(true)
    await expect(cancelRotation(deps, record)).rejects.toMatchObject({
      code: "backupPasskey.notCancellable",
    })
    expect(await store.get(OWNER)).toEqual(record)
  })

  it("keeps a change over its funding's floor mined at the deposit address but not yet settled", async () => {
    const { deps, store, landing } = harness()
    balances(deps, FLOOR, FLOOR - 1n)
    const record = signedRecord("published", { plan: DEPOSITING })
    await store.put(record)
    expect(cancellable(record, await landing(record))).toBe(true)
    await expect(cancelRotation(deps, record)).rejects.toMatchObject({
      code: "backupPasskey.notCancellable",
    })
    expect(await store.get(OWNER)).toEqual(record)
  })

  it("keeps a change over less than its funding once a sweep took money from the deposit address", async () => {
    const { deps, store, landing } = harness({
      balance: FLOOR - 1n,
      sweep: { index: "3", blockNumber: 60, blockHash: word(0x60), credited: 1400n },
    })
    const record = signedRecord("published", { plan: DEPOSITING })
    await store.put(record)
    expect(cancellable(record, await landing(record))).toBe(true)
    await expect(cancelRotation(deps, record)).rejects.toMatchObject({
      code: "backupPasskey.notCancellable",
    })
    expect(await store.get(OWNER)).toEqual(record)
  })

  it("keeps a corrupt record over less than its funding at the deposit address", async () => {
    const { deps, store, landing } = harness({ balance: 5n })
    ;(deps.verify as ReturnType<typeof vi.fn>).mockResolvedValue(CORRUPT)
    await store.put(signedRecord("published", { plan: DEPOSITING }))
    const corrupt = (await resumeRotation(deps, (await store.get(OWNER))!)).record
    expect(corrupt).toMatchObject({ phase: "attention", attention: "corrupt" })
    expect(cancellable(corrupt, await landing(corrupt))).toBe(true)
    await expect(cancelRotation(deps, corrupt)).rejects.toMatchObject({
      code: "backupPasskey.notCancellable",
    })
  })

  it("judges the record the store holds, not the snapshot handed in", async () => {
    const { deps, store, landing } = harness()
    const moved = addr(0x99)
    ;(deps.l1.sipaBalance as ReturnType<typeof vi.fn>).mockImplementation(async (sipa: string) =>
      sipa === moved ? 5n : 0n,
    )
    await store.put(signedRecord("signed", { rotation: storedRotation({ sipa: moved }) }))
    for (const snapshot of [rotationRecord(), signedRecord("signed")]) {
      const held = (await store.get(OWNER))!
      expect(cancellable(held, await landing(held))).toBe(true)
      await expect(cancelRotation(deps, snapshot)).rejects.toMatchObject({
        code: "backupPasskey.notCancellable",
      })
      expect((await store.get(OWNER))?.rotation?.sipa).toBe(moved)
    }
  })

  it("keeps a route park over money mined at the deposit address but not yet settled", async () => {
    const { deps, store, landing } = harness()
    ;(deps.l1.sipaBalance as ReturnType<typeof vi.fn>).mockImplementation(
      async (_sipa: string, at?: string) => (at === "latest" ? 5n : 0n),
    )
    ;(deps.route as ReturnType<typeof vi.fn>).mockResolvedValue("route")
    await store.put(signedRecord("signed"))
    const parked = (await resumeRotation(deps, (await store.get(OWNER))!)).record
    expect(parked).toMatchObject({ phase: "attention", attention: "route", suspended: "signed" })
    expect(cancellable(parked, await landing(parked))).toBe(true)
    await expect(cancelRotation(deps, parked)).rejects.toMatchObject({
      code: "backupPasskey.notCancellable",
    })
    expect((await store.get(OWNER))?.rotation?.sharedSecretSalt).toBe(
      storedRotation().sharedSecretSalt,
    )
  })

  it("keeps a signed change over money settled at its deposit address but gone on the latest block", async () => {
    const { deps, store, landing } = harness()
    balances(deps, 0n, 5n)
    const record = signedRecord("signed")
    await store.put(record)
    expect(cancellable(record, await landing(record))).toBe(true)
    await expect(cancelRotation(deps, record)).rejects.toMatchObject({
      code: "backupPasskey.notCancellable",
    })
    expect(await store.get(OWNER)).toEqual(record)
  })

  it("keeps a signed change over a sweep seen since it began", async () => {
    const { deps, store, world, landing } = harness()
    world.sweep = { index: "3", blockNumber: 60, blockHash: word(0x60), credited: 1400n }
    const record = signedRecord("signed")
    await store.put(record)
    expect(cancellable(record, await landing(record))).toBe(true)
    await expect(cancelRotation(deps, record)).rejects.toMatchObject({
      code: "backupPasskey.notCancellable",
    })
    expect(await store.get(OWNER)).toEqual(record)
  })

  it("refuses a cancel over an attempt replaced since, keeping the replacement", async () => {
    const { deps, store } = harness()
    await store.put(signedRecord("signed", { attemptId: "attempt-2" }))
    const replacement = await store.get(OWNER)
    await expect(cancelRotation(deps, signedRecord("signed"))).rejects.toMatchObject({
      code: "backupPasskey.attemptGone",
    })
    expect(await store.get(OWNER)).toEqual(replacement)
  })

  it("refuses a cancel by the stored record's phase, whatever the snapshot handed in", async () => {
    const { deps, store, landing } = harness()
    await store.put(signedRecord("rerooted", { fundings: [funding({ outcome: "swept" })] }))
    const stored = (await store.get(OWNER))!
    expect(cancellable(stored, await landing(stored))).toBe(false)
    await expect(cancelRotation(deps, signedRecord("signed"))).rejects.toMatchObject({
      code: "backupPasskey.notCancellable",
    })
    expect(await store.get(OWNER)).toEqual(stored)
  })

  it("keeps a record whose funding went out while its deposit address was read, and says it moved", async () => {
    const { deps, store } = harness()
    await store.put(signedRecord("published"))
    const snapshot = (await store.get(OWNER))!
    ;(deps.l1.sipaBalance as ReturnType<typeof vi.fn>).mockImplementationOnce(async () => {
      await store.put(signedRecord("funded", { fundings: [funding()] }))
      return 0n
    })
    await expect(cancelRotation(deps, snapshot)).rejects.toMatchObject({
      code: "backupPasskey.recordMoved",
    })
    expect((await store.get(OWNER))?.phase).toBe("funded")
  })

  it("judges a parked attempt by the phase it left", () => {
    const parked = (
      suspended: "signed" | "funded" | "rerooted",
      fundings = [funding({ outcome: "mined" })],
    ) => signedRecord("attention", { attention: "route", suspended, fundings })
    const judged = (record: BackupRotationRecord) =>
      cancellable(record, fundingInFlight(record, operationIndex([])))
    expect(judged(parked("signed", []))).toBe(true)
    expect(judged(parked("funded"))).toBe(false)
    expect(judged(parked("rerooted"))).toBe(false)
    expect(judged(signedRecord("attention", { attention: "corrupt", suspended: "moved" }))).toBe(
      false,
    )
  })

  it("keeps a corrupt record over every trace of a funding", async () => {
    const { deps, store, world, landing, payOp } = harness()
    ;(deps.verify as ReturnType<typeof vi.fn>).mockResolvedValue(CORRUPT)
    const dropped = unsentFunding({
      attemptId: "attempt-0",
      localId: fundingLocalId("attempt-0"),
      operationId: "withdraw-attempt-0",
      outcome: "dead",
    })
    const traces: (() => Promise<Partial<ReturnType<typeof signedRecord>>>)[] = [
      async () => {
        await payOp(dropped, word(30), { type: "failed", at: 6, cause: "dropped" })
        return { fundings: [dropped] }
      },
      async () => {
        world.rows.set("wdraw_backup_attempt-1", {
          phase: "l2_mined",
          l2TxHash: word(0x55),
          startTime: 1500,
          recipient: SIPA,
        })
        return { fundings: [unsentFunding()] }
      },
      async () => {
        world.rows.clear()
        world.sweep = { index: "3", blockNumber: 60, blockHash: word(0x60), credited: 1400n }
        return { fundings: [] }
      },
    ]
    for (const trace of traces) {
      await store.put(signedRecord("published", await trace()))
      const corrupt = (await resumeRotation(deps, (await store.get(OWNER))!)).record
      expect(cancellable(corrupt, await landing(corrupt))).toBe(true)
      await expect(cancelRotation(deps, corrupt)).rejects.toMatchObject({
        code: "backupPasskey.notCancellable",
      })
      expect(await store.get(OWNER)).not.toBeNull()
    }
  })

  it("strips a finished record, and parks one with the salt while a funding may still land", async () => {
    const { deps, store } = harness()
    await store.put(signedRecord("moved", { fundings: [funding({ outcome: "swept" })] }))
    const done = await finishRotation(deps, (await store.get(OWNER))!)
    expect(done.phase).toBe("done")
    expect(done.rotation?.sharedSecretSalt).toBeUndefined()
    expect(done.rotation?.signature).toBeUndefined()
    await store.put(
      signedRecord("moved", {
        fundings: [funding({ outcome: "swept" }), funding({ attemptId: "attempt-2" })],
      }),
    )
    const parked = await finishRotation(deps, (await store.get(OWNER))!)
    expect(parked).toMatchObject({ phase: "attention", attention: "stranded", suspended: "done" })
    expect(parked.rotation?.sharedSecretSalt).toBe(word(9))
    expect(parked.rotation?.signature).toBeUndefined()
  })

  it("keeps an earlier unswept mark through the finish, parking over done though the address now reads empty", async () => {
    const { deps, store } = harness()
    await store.put(
      signedRecord("moved", { fundings: [funding({ outcome: "swept" })], unswept: true }),
    )
    const parked = await finishRotation(deps, (await store.get(OWNER))!)
    expect(parked).toMatchObject({
      phase: "attention",
      attention: "stranded",
      suspended: "done",
      unswept: true,
    })
  })

  it("keeps the salt and parks over done when money sits at the deposit address at finish", async () => {
    const { deps, store } = harness()
    balances(deps, 5n, 0n)
    await store.put(signedRecord("moved", { fundings: [funding({ outcome: "swept" })] }))
    const parked = await finishRotation(deps, (await store.get(OWNER))!)
    expect(parked).toMatchObject({
      phase: "attention",
      attention: "stranded",
      suspended: "done",
      unswept: true,
    })
    expect(parked.rotation?.sharedSecretSalt).toBe(word(9))
    expect(parked.rotation?.signature).toBeUndefined()
  })
})

describe("saved records that do not read", () => {
  /** A harness whose saved record is damaged, over a store reopened on it. */
  async function damaged() {
    const run = harness()
    await run.store.put(signedRecord("published"))
    const key = `acct/backupRotations/${OWNER.toLowerCase()}`
    const raw = JSON.stringify({ ...signedRecord("published"), phase: "typo" })
    run.storage.set(key, raw)
    run.deps.store = reopen(run.storage)
    return { ...run, key, raw }
  }

  it("stops a resume rather than reading the record as gone", async () => {
    const { deps, storage, key, raw } = await damaged()
    await expect(resumeRotation(deps, signedRecord("published"))).rejects.toBeInstanceOf(
      WalletError,
    )
    expect(deps.publish).not.toHaveBeenCalled()
    expect(deps.fund).not.toHaveBeenCalled()
    expect(storage.get(key)).toBe(raw)
  })

  it("stops a resume and a cancel over a saved blob that does not parse, writing nothing", async () => {
    const { deps } = harness()
    const text = `{"${OWNER.toLowerCase()}": {"owner": "${OWNER}", "attemptId": "a`
    const storage = new Map([[BACKUP_ROTATION_KEY, text]])
    deps.store = reopen(storage)
    await expect(resumeRotation(deps, signedRecord("published"))).rejects.toBeInstanceOf(
      WalletError,
    )
    await expect(cancelRotation(deps, signedRecord("published"))).rejects.toBeInstanceOf(
      WalletError,
    )
    expect(deps.publish).not.toHaveBeenCalled()
    expect(deps.fund).not.toHaveBeenCalled()
    expect([...storage]).toEqual([[BACKUP_ROTATION_KEY, text]])
  })

  it("stops a cancel, keeping the record", async () => {
    const { deps, storage, key, raw } = await damaged()
    await expect(cancelRotation(deps, signedRecord("published"))).rejects.toBeInstanceOf(
      WalletError,
    )
    expect(storage.get(key)).toBe(raw)
  })
})
