import { describe, expect, it, vi } from "vitest"
import {
  fundRotation,
  FundingCheckpointError,
  publishRotation,
  RotationFlowError,
} from "../../../src/core/rotation/backupRotationFlow"
import { type BackupRotationRecord } from "../../../src/engine/backup/backupRotations"
import {
  addr,
  funding,
  OWNER,
  PLAN,
  signedRecord,
  storedRotation,
  word,
} from "../../__test-helpers__/backupRotation"
import { balances, DAI, DEPOSITING, FLOOR, harness, reopen } from "./rotationFlowHarness"

describe("funding", () => {
  it("marks a send that threw before its hash never-sent, and Fund again mints a new id beside it", async () => {
    const { deps, store } = harness()
    const proofFailed = new Error("proof failed")
    ;(deps.fund as ReturnType<typeof vi.fn>).mockRejectedValueOnce(proofFailed)
    await store.put(signedRecord("published"))
    await expect(fundRotation(deps, (await store.get(OWNER))!)).rejects.toBe(proofFailed)
    const after = (await store.get(OWNER))!
    expect(after.phase).toBe("published")
    expect(after.fundings).toMatchObject([{ attemptId: "attempt-1", outcome: "never-sent" }])
    const again = (await fundRotation(deps, after)).record
    expect(again.phase).toBe("funded")
    expect(again.fundings.map((f) => f.attemptId)).toEqual(["attempt-1", "attempt-2"])
    expect(again.fundings[0]?.outcome).toBe("never-sent")
  })

  it("aborts the send when the hash cannot be written, so nothing goes out", async () => {
    const { deps, store } = harness()
    await store.put(signedRecord("published"))
    const record = (await store.get(OWNER))!
    const sent: string[] = []
    ;(deps.fund as ReturnType<typeof vi.fn>).mockImplementationOnce(async (_r, _f, onTxHash) => {
      await store.remove(OWNER)
      await onTxHash(word(0x101), { expiresAtMs: 5000 })
      sent.push("sent")
    })
    await expect(fundRotation(deps, record)).rejects.toThrow(FundingCheckpointError)
    expect(sent).toEqual([])
  })

  it("aborts the send when the tracker's row cannot be stamped, leaving the entry never-sent", async () => {
    const { deps, store } = harness()
    ;(deps.tracker.stamp as ReturnType<typeof vi.fn>).mockRejectedValueOnce(new Error("locked"))
    await store.put(signedRecord("published"))
    await expect(fundRotation(deps, (await store.get(OWNER))!)).rejects.toThrow(
      FundingCheckpointError,
    )
    const after = (await store.get(OWNER))!
    expect(after.phase).toBe("published")
    expect(after.fundings[0]).toMatchObject({ txHash: word(0x101), outcome: "never-sent" })
  })

  it("declines the send when a resume parked the record while its funding proved, and the record still reads", async () => {
    const { deps, store, storage } = harness()
    await store.put(signedRecord("published"))
    const record = (await store.get(OWNER))!
    const sent: string[] = []
    ;(deps.fund as ReturnType<typeof vi.fn>).mockImplementationOnce(async (_r, _f, onTxHash) => {
      const proving = (await store.get(OWNER))!
      await store.put({
        ...proving,
        phase: "attention",
        attention: "corrupt",
        suspended: "published",
      })
      await onTxHash(word(0x101), { expiresAtMs: 5000 })
      sent.push("sent")
    })
    await expect(fundRotation(deps, record)).rejects.toThrow(FundingCheckpointError)
    expect(sent).toEqual([])
    const after = (await reopen(storage).get(OWNER))!
    expect(after).toMatchObject({
      phase: "attention",
      attention: "corrupt",
      suspended: "published",
    })
    expect(after.fundings[0]).toMatchObject({ outcome: "never-sent" })
    expect(after.fundings[0]?.txHash).toBeUndefined()
  })

  it("sends once when two callers fund the same record", async () => {
    const { deps, store } = harness()
    await store.put(signedRecord("published"))
    const record = (await store.get(OWNER))!
    const results = await Promise.allSettled([
      fundRotation(deps, record),
      fundRotation(deps, record),
    ])
    expect(results.map((r) => r.status).sort()).toEqual(["fulfilled", "rejected"])
    expect(deps.fund).toHaveBeenCalledTimes(1)
    expect((await store.get(OWNER))?.fundings).toHaveLength(1)
  })

  it("refuses a second funding while one may still land", async () => {
    const { deps, store } = harness()
    await store.put(signedRecord("funded", { fundings: [funding()] }))
    await expect(fundRotation(deps, (await store.get(OWNER))!)).rejects.toThrow(RotationFlowError)
    await store.put(signedRecord("published", { fundings: [funding({ txHash: undefined })] }))
    await expect(fundRotation(deps, (await store.get(OWNER))!)).rejects.toMatchObject({
      code: "funding-open",
    })
    expect(deps.fund).not.toHaveBeenCalled()
  })

  it("moves on without a send when the deposit address already holds settled money", async () => {
    const { deps, store, world } = harness()
    world.balance = 1400n
    await store.put(
      signedRecord("published", {
        fundings: [funding({ txHash: undefined, outcome: "never-sent" })],
      }),
    )
    expect((await fundRotation(deps, (await store.get(OWNER))!)).record.phase).toBe("funded")
    expect(deps.fund).not.toHaveBeenCalled()
  })

  it("sends the funding over less than the plan's deposit less its margin, and none over that", async () => {
    const { deps, store, world } = harness({ balance: FLOOR - 1n })
    await store.put(signedRecord("published", { plan: DEPOSITING }))
    const funded = (await fundRotation(deps, (await store.get(OWNER))!)).record
    expect(funded.phase).toBe("funded")
    expect(funded.fundings[0]?.txHash).toBeDefined()
    expect(deps.fund).toHaveBeenCalledTimes(1)
    world.balance = FLOOR
    await store.put(signedRecord("published", { plan: DEPOSITING }))
    expect((await fundRotation(deps, (await store.get(OWNER))!)).record.phase).toBe("funded")
    expect(deps.fund).toHaveBeenCalledTimes(1)
  })

  it("sends the funding when the deposit address holds nothing", async () => {
    const { deps, store } = harness()
    await store.put(signedRecord("published"))
    const funded = (await fundRotation(deps, (await store.get(OWNER))!)).record
    expect(funded.phase).toBe("funded")
    expect(deps.fund).toHaveBeenCalledTimes(1)
    expect(funded.fundings[0]?.txHash).toBeDefined()
  })

  it("writes the chosen prover tip on the plan with the funding entry, the deposit and credit unchanged", async () => {
    const { deps, store } = harness()
    await store.put(signedRecord("published", { plan: DEPOSITING }))
    const funded = (await fundRotation(deps, (await store.get(OWNER))!, (4n * DAI) / 10n)).record
    expect(funded.phase).toBe("funded")
    expect(funded.plan).toEqual({
      ...DEPOSITING,
      fundingAmount: ((25n * DAI) / 10n).toString(),
      proverTip: ((4n * DAI) / 10n).toString(),
    })
    const sent = (deps.fund as ReturnType<typeof vi.fn>).mock.calls[0]![0] as BackupRotationRecord
    expect(sent.plan).toEqual(funded.plan)
    expect(sent.fundings).toHaveLength(1)
  })

  it("funds again from the untipped amount: no tip restores it and drops the field, another tip replaces it", async () => {
    const { deps, store } = harness()
    const tipped = { ...PLAN, fundingAmount: "2400", proverTip: "400" }
    const unsent = { fundings: [funding({ txHash: undefined, outcome: "never-sent" as const })] }
    await store.put(signedRecord("published", { plan: tipped, ...unsent }))
    const standard = (await fundRotation(deps, (await store.get(OWNER))!)).record
    expect(standard.plan).toEqual(PLAN)
    expect(standard.plan?.proverTip).toBeUndefined()
    await store.put(signedRecord("published", { plan: tipped, ...unsent }))
    const faster = (await fundRotation(deps, (await store.get(OWNER))!, 700n)).record
    expect(faster.plan).toEqual({ ...PLAN, fundingAmount: "2700", proverTip: "700" })
  })

  it("keeps the tipped plan when the send throws before the hash, the entry never-sent", async () => {
    const { deps, store } = harness()
    const refused = new Error("refused")
    ;(deps.fund as ReturnType<typeof vi.fn>).mockRejectedValueOnce(refused)
    await store.put(signedRecord("published"))
    await expect(fundRotation(deps, (await store.get(OWNER))!, 400n)).rejects.toBe(refused)
    const after = (await store.get(OWNER))!
    expect(after.phase).toBe("published")
    expect(after.fundings[0]).toMatchObject({ outcome: "never-sent" })
    expect(after.plan).toEqual({ ...PLAN, fundingAmount: "2400", proverTip: "400" })
  })

  it("writes no tip when the seeding write is declined over a record that moved", async () => {
    const { deps, store } = harness()
    await store.put(signedRecord("published"))
    const snapshot = (await store.get(OWNER))!
    await store.put(
      signedRecord("published", {
        fundings: [funding({ txHash: undefined, outcome: "never-sent" })],
      }),
    )
    await expect(fundRotation(deps, snapshot, 400n)).rejects.toThrow(RotationFlowError)
    expect(deps.fund).not.toHaveBeenCalled()
    const after = (await store.get(OWNER))!
    expect(after.plan).toEqual(PLAN)
    expect(after.fundings).toHaveLength(1)
  })

  it("keeps the winner's tip when two callers fund the same record with different tips", async () => {
    const { deps, store } = harness()
    await store.put(signedRecord("published"))
    const record = (await store.get(OWNER))!
    const results = await Promise.allSettled([
      fundRotation(deps, record, 400n),
      fundRotation(deps, record, 700n),
    ])
    expect(results.map((r) => r.status).sort()).toEqual(["fulfilled", "rejected"])
    expect(deps.fund).toHaveBeenCalledTimes(1)
    const sent = (deps.fund as ReturnType<typeof vi.fn>).mock.calls[0]![0] as BackupRotationRecord
    const after = (await store.get(OWNER))!
    expect(after.fundings).toHaveLength(1)
    expect(["400", "700"]).toContain(after.plan?.proverTip)
    expect(after.plan).toEqual(sent.plan)
  })

  it("writes no tip when the deposit address already holds the funding", async () => {
    const { deps, store, world } = harness()
    world.balance = 1400n
    await store.put(signedRecord("published"))
    const funded = (await fundRotation(deps, (await store.get(OWNER))!, 400n)).record
    expect(funded.phase).toBe("funded")
    expect(deps.fund).not.toHaveBeenCalled()
    expect(funded.plan).toEqual(PLAN)
  })

  it("re-runs the fundability read and the route before a funding", async () => {
    const { deps, store } = harness()
    ;(deps.route as ReturnType<typeof vi.fn>).mockResolvedValueOnce("route")
    await store.put(signedRecord("published"))
    const parked = (await fundRotation(deps, (await store.get(OWNER))!)).record
    expect(parked).toMatchObject({ phase: "attention", attention: "route" })
    expect(deps.fund).not.toHaveBeenCalled()
    ;(deps.fundability as ReturnType<typeof vi.fn>).mockResolvedValueOnce("applied")
    await store.put(signedRecord("published"))
    const installed = (await fundRotation(deps, (await store.get(OWNER))!)).record
    expect(installed.phase).toBe("installed")
    expect(deps.fund).not.toHaveBeenCalled()
  })

  it("restarts a superseded change whose deposit address is empty, and strands one whose address holds money", async () => {
    const { deps, store, world } = harness()
    ;(deps.fundability as ReturnType<typeof vi.fn>).mockResolvedValue("superseded")
    await store.put(signedRecord("published"))
    expect((await fundRotation(deps, (await store.get(OWNER))!)).record).toMatchObject({
      phase: "created",
      rotation: undefined,
    })
    world.balance = 500n
    await store.put(signedRecord("published"))
    expect((await fundRotation(deps, (await store.get(OWNER))!)).record).toMatchObject({
      phase: "attention",
      attention: "stranded",
      suspended: "published",
    })
    expect(deps.fund).not.toHaveBeenCalled()
  })

  it("restarts a superseded change over less than its funding, and strands one over that not yet settled", async () => {
    const { deps, store } = harness({ balance: FLOOR - 1n })
    ;(deps.fundability as ReturnType<typeof vi.fn>).mockResolvedValue("superseded")
    for (const [phase, step] of [
      ["signed", publishRotation],
      ["published", fundRotation],
    ] as const) {
      await store.put(signedRecord(phase, { plan: DEPOSITING }))
      expect((await step(deps, (await store.get(OWNER))!)).record).toMatchObject({
        phase: "created",
        rotation: undefined,
      })
    }
    balances(deps, FLOOR, 0n)
    await store.put(signedRecord("published", { plan: DEPOSITING }))
    const parked = (await fundRotation(deps, (await store.get(OWNER))!)).record
    expect(parked).toMatchObject({
      phase: "attention",
      attention: "stranded",
      suspended: "published",
    })
    expect(parked.rotation?.sharedSecretSalt).toBe(storedRotation().sharedSecretSalt)
    expect(deps.publish).not.toHaveBeenCalled()
    expect(deps.fund).not.toHaveBeenCalled()
  })

  it("keeps a funding another caller sent while this one was still reading the factory", async () => {
    const { deps, store } = harness()
    await store.put(signedRecord("published"))
    const record = (await store.get(OWNER))!
    let release!: () => void
    const reading = new Promise<void>((r) => (release = r))
    ;(deps.fundability as ReturnType<typeof vi.fn>).mockImplementationOnce(async () => {
      await reading
      return "superseded"
    })
    const slow = fundRotation(deps, record)
    await new Promise((r) => setTimeout(r, 0))
    const fast = await fundRotation(deps, record)
    expect(fast.record).toMatchObject({ phase: "funded", fundings: [{ txHash: word(0x101) }] })
    release()
    await expect(slow).rejects.toMatchObject({ code: "phase" })
    const kept = (await store.get(OWNER))!
    expect(kept).toMatchObject({ phase: "funded", fundings: [{ txHash: word(0x101) }] })
    expect(kept.rotation?.signature).toBeDefined()
    expect(deps.fund).toHaveBeenCalledTimes(1)
  })

  it("never restarts a replacement signed since the factory was read", async () => {
    const { deps, store } = harness()
    await store.put(signedRecord("published"))
    const record = (await store.get(OWNER))!
    let release!: () => void
    const reading = new Promise<void>((r) => (release = r))
    ;(deps.fundability as ReturnType<typeof vi.fn>).mockImplementationOnce(async () => {
      await reading
      return "superseded"
    })
    const slow = fundRotation(deps, record)
    await new Promise((r) => setTimeout(r, 0))
    await store.put(signedRecord("published", { rotation: storedRotation({ sipa: addr(21) }) }))
    release()
    await expect(slow).rejects.toMatchObject({ code: "phase" })
    expect(await store.get(OWNER)).toMatchObject({
      phase: "published",
      rotation: { sipa: addr(21) },
    })
    expect(deps.fund).not.toHaveBeenCalled()
  })
})
