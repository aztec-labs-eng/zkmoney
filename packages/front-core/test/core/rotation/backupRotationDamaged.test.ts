import { TxStatus } from "@aztec-labs/stdlib/tx"
import { describe, expect, it, vi } from "vitest"
import { resumeRotation } from "../../../src/core/rotation/backupRotationFlow"
import {
  fundingLocalId,
  type BackupRotationRecord,
} from "../../../src/engine/backup/backupRotations"
import { funding, OWNER, SIPA, signedRecord, word } from "../../__test-helpers__/backupRotation"
import { balances, CORRUPT, harness, receipt, type World } from "./rotationFlowHarness"

describe("a damaged record whose change the chain shows applied", () => {
  /** The settled block of the harness, which an install is read at. */
  const SETTLED = word(0xf1)
  const RECOVERY = word(0xaa)
  const fundability = (deps: ReturnType<typeof harness>["deps"]) =>
    deps.fundability as ReturnType<typeof vi.fn>

  /** A record parked as corrupt at `suspended`, the chain's read of its change answering `live`. */
  const parkedAt = async (
    suspended: BackupRotationRecord["phase"],
    live: "applied" | "applied-pending",
    over: Partial<World> = {},
  ) => {
    const made = harness(over)
    fundability(made.deps).mockResolvedValue(live)
    await made.store.put(signedRecord("attention", { attention: "corrupt", suspended }))
    return made
  }

  it.each(["signed", "published", "funded"] as const)(
    "installs one parked at %s, and re-roots it",
    async (suspended) => {
      const { deps, store } = await parkedAt(suspended, "applied")
      const { record } = await resumeRotation(deps, (await store.get(OWNER))!)
      expect(record).toMatchObject({
        phase: "rerooted",
        installed: { blockHash: SETTLED },
        reroot: { switched: true },
      })
      expect(record.attention).toBeUndefined()
      expect(record.unswept).toBeUndefined()
    },
  )

  it.each([
    ["a parked one", signedRecord("attention", { attention: "corrupt", suspended: "funded" })],
    ["one that fails its check, which stays unparked,", signedRecord("funded")],
  ])("waits on %s while applied at the latest block only, then installs it", async (_, saved) => {
    const { deps, store } = harness()
    ;(deps.verify as ReturnType<typeof vi.fn>).mockResolvedValue(CORRUPT)
    fundability(deps).mockResolvedValue("applied-pending")
    await store.put(saved)
    const waiting = await resumeRotation(deps, (await store.get(OWNER))!)
    expect(waiting.wait).toBe("applied-pending")
    expect(waiting.record.phase).toBe(saved.phase)
    expect(waiting.record.attention).toBe(saved.attention)
    fundability(deps).mockResolvedValue("applied")
    expect((await resumeRotation(deps, waiting.record)).record.phase).toBe("rerooted")
  })

  it("reports funds at the deposit address of one it installs", async () => {
    const { deps, store } = await parkedAt("funded", "applied", { balance: 1400n })
    const { record } = await resumeRotation(deps, (await store.get(OWNER))!)
    expect(record).toMatchObject({ phase: "rerooted", unswept: true })
  })

  /** The re-root ran. */
  const REROOTED = { phase: "rerooted", reroot: { switched: true } }
  /** The move planned its run over the one-key account's balance. */
  const MOVING = { phase: "rerooted", move: { runs: [{ m: 2 }] } }

  it.each([
    ["swept", REROOTED],
    ["installed", REROOTED],
    ["rerooted", MOVING],
    ["moved", MOVING],
  ] as const)("lifts the park of one that had run at %s, and goes on", async (suspended, on) => {
    const { deps, store } = await parkedAt(suspended, "applied")
    const { record } = await resumeRotation(deps, (await store.get(OWNER))!)
    expect(record).toMatchObject(on)
    expect(record.attention).toBeUndefined()
    expect(record.installed).toBeUndefined()
  })

  it.each([
    ["funded", { ...REROOTED, installed: { blockHash: SETTLED } }],
    ["swept", REROOTED],
    ["rerooted", MOVING],
  ] as const)("never parks one at %s that fails its check", async (phase, on) => {
    const { deps, store } = harness()
    ;(deps.verify as ReturnType<typeof vi.fn>).mockResolvedValue(CORRUPT)
    fundability(deps).mockResolvedValue("applied")
    await store.put(signedRecord(phase))
    const { record } = await resumeRotation(deps, (await store.get(OWNER))!)
    expect(record).toMatchObject(on)
    expect(record.attention).toBeUndefined()
  })

  it("keeps a paused move paused when its record fails the check", async () => {
    const { deps, store } = harness()
    ;(deps.verify as ReturnType<typeof vi.fn>).mockResolvedValue(CORRUPT)
    fundability(deps).mockResolvedValue("applied")
    await store.put(signedRecord("attention", { attention: "move", suspended: "rerooted" }))
    const { record } = await resumeRotation(deps, (await store.get(OWNER))!)
    expect(record).toMatchObject({ phase: "attention", attention: "move", suspended: "rerooted" })
  })

  it("parks one that fails its check when the read of its change fails", async () => {
    const { deps, store } = harness()
    ;(deps.verify as ReturnType<typeof vi.fn>).mockResolvedValue(CORRUPT)
    fundability(deps).mockRejectedValue(new Error("down"))
    await store.put(signedRecord("rerooted"))
    const { record } = await resumeRotation(deps, (await store.get(OWNER))!)
    expect(record).toMatchObject({
      phase: "attention",
      attention: "corrupt",
      suspended: "rerooted",
    })
  })

  it("ends a parked one on its settled recovery when the read of its change fails", async () => {
    const { deps, store, world } = harness({ recovery: RECOVERY })
    fundability(deps).mockRejectedValue(new Error("down"))
    world.rows.set(fundingLocalId("attempt-1"), {
      phase: "done",
      l2TxHash: word(30),
      withdrawalId: word(0x77),
      startTime: 5,
      recipient: SIPA,
    })
    await store.put(
      signedRecord("attention", {
        attention: "corrupt",
        suspended: "funded",
        fundings: [funding({ outcome: "mined" })],
      }),
    )
    balances(deps, 0n, 0n)
    const { record } = await resumeRotation(deps, (await store.get(OWNER))!)
    expect(record).toMatchObject({ phase: "recovered", recovered: { txHash: RECOVERY } })
  })

  it.each(["funded", "rerooted"] as const)(
    "leaves one parked at %s over a funding row that names another transaction",
    async (suspended) => {
      const { deps, store, world, payOp } = await parkedAt(suspended, "applied")
      await payOp(funding(), word(30))
      world.receipts.set(word(30), receipt(TxStatus.PROVEN))
      world.rows.set(fundingLocalId("attempt-1"), {
        phase: "done",
        l2TxHash: word(31),
        withdrawalId: word(0x77),
        startTime: 5,
        recipient: SIPA,
      })
      await store.put(
        signedRecord("attention", { attention: "corrupt", suspended, fundings: [funding()] }),
      )
      const { record } = await resumeRotation(deps, (await store.get(OWNER))!)
      expect(record).toMatchObject({ phase: "attention", attention: "corrupt", suspended })
      expect(record.installed).toBeUndefined()
    },
  )
})
