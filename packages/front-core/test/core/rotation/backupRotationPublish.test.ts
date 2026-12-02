import { BackupSetConflictError } from "@obsidion/sdk"
import { describe, expect, it, vi } from "vitest"
import {
  fundRotation,
  PUBLISH_INTERVAL_MS,
  publishDue,
  publishLanded,
  publishRotation,
  recordPublishHash,
  recordPublishLanded,
  recordPublishSend,
  resumeRotation,
} from "../../../src/core/rotation/backupRotationFlow"
import { BACKUP_ROTATION_KEY } from "../../../src/storageMigrations/backupRotations"
import {
  addr,
  funding,
  OWNER,
  rotationRecord,
  signedRecord,
  storedRotation,
  word,
} from "../../__test-helpers__/backupRotation"
import { harness, reopen } from "./rotationFlowHarness"

describe("publishing", () => {
  it("parks the attempt when the route does not pay, and returns it where it was when it does again", async () => {
    const { deps, store } = harness()
    ;(deps.route as ReturnType<typeof vi.fn>).mockResolvedValueOnce("route")
    await store.put(signedRecord("signed"))
    const parked = (await publishRotation(deps, (await store.get(OWNER))!)).record
    expect(parked).toMatchObject({ phase: "attention", attention: "route", suspended: "signed" })
    expect(deps.publish).not.toHaveBeenCalled()
    ;(deps.route as ReturnType<typeof vi.fn>).mockResolvedValueOnce("route")
    expect((await resumeRotation(deps, parked)).record.phase).toBe("attention")
    const back = (await resumeRotation(deps, parked)).record
    expect(back).toMatchObject({ phase: "published" })
    expect([back.suspended, back.attention]).toEqual([undefined, undefined])
    expect(deps.publish).toHaveBeenCalledTimes(1)
    ;(deps.route as ReturnType<typeof vi.fn>).mockResolvedValueOnce("route")
    const parkedAgain = (await fundRotation(deps, back)).record
    expect(parkedAgain).toMatchObject({ phase: "attention", suspended: "published" })
    expect(await resumeRotation(deps, parkedAgain)).toMatchObject({
      wait: "funding",
      record: { phase: "published" },
    })
    expect(deps.publish).toHaveBeenCalledTimes(1)
    expect(deps.fund).not.toHaveBeenCalled()
  })

  it("publishes nothing for a replacement signed while the first publish was still on the rail", async () => {
    const { deps, store } = harness()
    await store.put(signedRecord("signed"))
    const record = (await store.get(OWNER))!
    let release!: () => void
    const enqueuing = new Promise<void>((r) => (release = r))
    ;(deps.publish as ReturnType<typeof vi.fn>).mockImplementationOnce(async () => {
      await enqueuing
    })
    const slow = publishRotation(deps, record)
    await new Promise((r) => setTimeout(r, 0))
    const replacement = signedRecord("signed", { rotation: storedRotation({ sipa: addr(21) }) })
    await store.put(replacement)
    release()
    await expect(slow).rejects.toMatchObject({ code: "phase" })
    expect(await store.get(OWNER)).toMatchObject({ phase: "signed", rotation: { sipa: addr(21) } })
    expect(deps.publish).toHaveBeenCalledTimes(1)
  })

  it("keeps the accounting the executor wrote while the publish was still enqueuing", async () => {
    const { deps, store } = harness()
    await store.put(signedRecord("signed"))
    const record = (await store.get(OWNER))!
    let release!: () => void
    const enqueuing = new Promise<void>((r) => (release = r))
    ;(deps.publish as ReturnType<typeof vi.fn>).mockImplementationOnce(async () => {
      await enqueuing
    })
    const slow = publishRotation(deps, record)
    await new Promise((r) => setTimeout(r, 0))
    const counted = await recordPublishSend(deps, (await store.get(OWNER))!)
    await recordPublishLanded(deps, counted, { txHash: word(0x77), l2Block: 12 })
    release()
    const published = (await slow).record
    expect(published.phase).toBe("published")
    expect(published.publish).toMatchObject({ count: 1, history: [{ l2Block: 12 }] })
    expect(publishLanded(published, 12)).toBe(true)
  })

  it("publishes nothing over a record past signed, leaving it where it was", async () => {
    const { deps, store } = harness()
    await store.put(signedRecord("funded", { fundings: [funding()] }))
    const record = (await store.get(OWNER))!
    await expect(publishRotation(deps, record)).rejects.toMatchObject({ code: "phase" })
    expect(deps.publish).not.toHaveBeenCalled()
    expect(await store.get(OWNER)).toEqual(record)
  })

  it("marks a conflict when the keys moved, and installed when the change already ran", async () => {
    const { deps, store } = harness()
    ;(deps.fundability as ReturnType<typeof vi.fn>).mockRejectedValueOnce(
      new BackupSetConflictError("keys", [], []),
    )
    await store.put(signedRecord("signed"))
    expect((await publishRotation(deps, (await store.get(OWNER))!)).record.phase).toBe("conflict")
    await store.put(signedRecord("signed"))
    ;(deps.fundability as ReturnType<typeof vi.fn>).mockResolvedValueOnce("applied")
    const installed = (await publishRotation(deps, (await store.get(OWNER))!)).record
    expect(installed).toMatchObject({ phase: "installed", installed: { blockHash: word(0xf1) } })
    expect(deps.publish).not.toHaveBeenCalled()
  })

  it("restarts at created, the backup kept, when the factory no longer clones the signed change", async () => {
    const { deps, store } = harness()
    ;(deps.fundability as ReturnType<typeof vi.fn>).mockResolvedValue("superseded")
    for (const phase of ["signed", "published"] as const) {
      await store.put(signedRecord(phase, { publish: { count: 1, history: [] } }))
      const restarted = (await resumeRotation(deps, (await store.get(OWNER))!)).record
      expect(restarted).toMatchObject({
        phase: "created",
        plan: undefined,
        rotation: undefined,
        fromBlock: undefined,
        publish: undefined,
      })
      expect(restarted.backup.envelopeHex).toBe("01".repeat(62))
      expect(await store.get(OWNER)).toEqual(restarted)
    }
    await store.put(signedRecord("published"))
    expect((await fundRotation(deps, (await store.get(OWNER))!)).record.phase).toBe("created")
    expect(deps.publish).not.toHaveBeenCalled()
    expect(deps.fund).not.toHaveBeenCalled()
    await store.put(signedRecord("funded", { fundings: [funding()] }))
    expect((await resumeRotation(deps, (await store.get(OWNER))!)).record).toMatchObject({
      phase: "attention",
      attention: "stranded",
      suspended: "funded",
    })
  })

  it("waits, unchanged, while the change is applied at latest only", async () => {
    const { deps, store } = harness()
    ;(deps.fundability as ReturnType<typeof vi.fn>).mockResolvedValue("applied-pending")
    await store.put(signedRecord("signed"))
    const result = await publishRotation(deps, (await store.get(OWNER))!)
    expect(result).toMatchObject({ wait: "applied-pending", record: { phase: "signed" } })
    expect(deps.publish).not.toHaveBeenCalled()
  })

  it("keeps the republish accounting: the count before each send, the landing after", async () => {
    const { deps, store } = harness()
    await store.put(signedRecord("published", { publish: { count: 0, history: [] } }))
    const counted = await recordPublishSend(deps, (await store.get(OWNER))!)
    expect(counted.publish).toMatchObject({ count: 1, lastAt: 2000 })
    expect(publishDue(counted.publish, 2000 + PUBLISH_INTERVAL_MS - 1)).toEqual({
      due: false,
      at: 2000 + PUBLISH_INTERVAL_MS,
    })
    expect(publishDue(counted.publish, 2000 + PUBLISH_INTERVAL_MS)).toEqual({ due: true })
    expect(publishDue(undefined, 0)).toEqual({ due: true })
    const landed = await recordPublishLanded(deps, counted, { txHash: word(0x77), l2Block: 12 })
    expect(landed.publish?.history).toEqual([{ txHash: word(0x77), l2Block: 12, at: 2000 }])
    expect(publishLanded(landed, 12)).toBe(true)
    expect(publishLanded(landed, 13)).toBe(false)
  })

  it("keeps every landing in the history, the latest last", async () => {
    const { deps, store } = harness()
    await store.put(signedRecord("published", { publish: { count: 2, history: [] } }))
    const first = await recordPublishLanded(deps, (await store.get(OWNER))!, {
      txHash: word(0x77),
      l2Block: 12,
    })
    const second = await recordPublishLanded(deps, first, { txHash: word(0x78), l2Block: 15 })
    expect(second.publish?.history.map((landed) => landed.l2Block)).toEqual([12, 15])
  })

  it("declines the republish accounting over a change signed since, leaving the replacement's", async () => {
    const { deps, store } = harness()
    const first = signedRecord("published", { publish: { count: 1, history: [] } })
    await store.put(signedRecord("published", { rotation: storedRotation({ sipa: addr(21) }) }))
    const replacement = await store.get(OWNER)
    for (const write of [
      () => recordPublishSend(deps, first),
      () => recordPublishHash(deps, first, word(0x77)),
      () => recordPublishLanded(deps, first, { txHash: word(0x77), l2Block: 12 }),
    ])
      await expect(write()).rejects.toMatchObject({ code: "phase" })
    expect(await store.get(OWNER)).toEqual(replacement)
  })

  it("publishes a record carried from the saved blob with its envelopes byte for byte, and keeps them through the funding", async () => {
    const { deps } = harness()
    const envelopeHex = "e5".repeat(62)
    const envelope = `0x${"c3".repeat(97)}` as const
    const carried = signedRecord("signed", {
      backup: { ...rotationRecord().backup, envelopeHex },
      rotation: storedRotation({ add: { ...storedRotation().add, envelope } }),
    })
    const storage = new Map([
      [BACKUP_ROTATION_KEY, JSON.stringify({ [OWNER.toLowerCase()]: carried })],
    ])
    deps.store = reopen(storage)
    const saved = () => storage.get(`acct/backupRotations/${OWNER.toLowerCase()}`)
    const published = (await resumeRotation(deps, (await deps.store.get(OWNER))!)).record
    expect(published.phase).toBe("published")
    expect(deps.publish).toHaveBeenCalledWith(
      expect.objectContaining({ attemptId: carried.attemptId }),
      expect.objectContaining({ add: expect.objectContaining({ envelope }) }),
    )
    expect(saved()).toContain(`"envelopeHex":"${envelopeHex}"`)
    expect(saved()).toContain(`"envelope":"${envelope}"`)
    expect((await fundRotation(deps, published)).record.fundings).toHaveLength(1)
    expect(saved()).toContain(`"envelopeHex":"${envelopeHex}"`)
    expect(saved()).toContain(`"envelope":"${envelope}"`)
  })
})
