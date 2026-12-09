/** A rotation address's republish: owed once after the funding, and again only when asked. */
import { describe, expect, it } from "vitest"
import {
  broadcastJob,
  createSipaDeposits,
  loadRecords,
  memoryBackend,
  openDatabase,
  type BackupRotationRecord,
} from "@obsidion/front-core/headless"
import { republishRotationAddress } from "../../../src/flows/backupPasskey/rotationPublish"
import { oweRotationBroadcast } from "../../../src/flows/broadcasts/rotationBroadcastExecutor"

const SIPA = "0x00000000000000000000000000000000000000c3"
const OWNER = "0x00000000000000000000000000000000000000aa"
const record = { rotation: { sipa: SIPA } } as unknown as BackupRotationRecord

async function open() {
  let clock = 1_000
  const now = () => ++clock
  const sipaDeposits = createSipaDeposits({ db: openDatabase(memoryBackend()), account: true, now })
  await sipaDeposits.ready
  await loadRecords(sipaDeposits.view)
  const session = {
    sipaDeposits,
    page: { now },
    tasks: { sipaBroadcasts: {} as never },
    wake: async () => undefined,
  }
  return {
    session,
    job: () => broadcastJob(sipaDeposits.view.get().records, SIPA),
    land: () => sipaDeposits.apply(SIPA, { type: "broadcastLanded" }),
    republish: (again: boolean) =>
      republishRotationAddress(session, OWNER, record, async () => 42, again),
  }
}

describe("a rotation address's republish", () => {
  it("reopens the broadcast that landed before the funding, once", async () => {
    const { session, job, land, republish } = await open()
    await oweRotationBroadcast(session, OWNER, SIPA)
    await land()
    expect(job()?.fundedAt).toBeUndefined()

    expect(await republish(false)).toBe(true)
    expect(job()).toMatchObject({ state: "queued", republishSince: 42 })
    expect(job()?.fundedAt).toBeDefined()
    // Owed and not yet sent: nothing to reopen.
    expect(await republish(true)).toBe(false)

    await land()
    expect(await republish(false)).toBe(false)
    expect(job()?.state).toBe("landed")
  })

  it("reopens a broadcast sent since the funding when asked again", async () => {
    const { session, job, land, republish } = await open()
    await oweRotationBroadcast(session, OWNER, SIPA)
    await land()
    await republish(false)
    await land()

    expect(await republish(true)).toBe(true)
    expect(job()?.state).toBe("queued")
  })

  it("owes the job the ledger lost as one that follows the funding", async () => {
    const { job, land, republish } = await open()
    expect(await republish(false)).toBe(true)
    expect(job()).toMatchObject({ state: "queued", republishSince: 42 })
    await land()
    expect(await republish(false)).toBe(false)
  })
})
