/**
 * The writes of the paylink's own registration send: it drops the job it replaces, owes its own
 * `sent` once the hash is known, and lands it. Each changes a job and its Operation in one write,
 * so no Operation outlives its job.
 */
import { describe, expect, it } from "vitest"
import {
  broadcastJob,
  createOperations,
  createSipaDeposits,
  dropBroadcast,
  landBroadcast,
  loadRecords,
  memoryBackend,
  openDatabase,
  type OwedBroadcast,
} from "@obsidion/front-core/headless"
import { broadcastOperation } from "../../../src/flows/broadcasts/broadcastOperation"
import { oweSentBroadcast } from "../../../src/flows/broadcasts/oweSentBroadcast"

const ADDRESS = "0x00000000000000000000000000000000000000c3"
const registration: Omit<OwedBroadcast, "operationId"> = {
  kind: "registration",
  source: { type: "registration", account: "0x00000000000000000000000000000000000000aa" },
}

async function open() {
  const backend = memoryBackend()
  const db = openDatabase(backend)
  let clock = 1_000
  const now = () => ++clock
  const sipaDeposits = createSipaDeposits({ db, account: true, now })
  const operations = createOperations({ db, now })
  await sipaDeposits.ready
  await loadRecords(sipaDeposits.view)
  await loadRecords(operations.view)
  let commits = 0
  db.onCommit(() => void commits++)
  const session = { db, sipaDeposits, operations, page: { now } }
  return {
    backend,
    session,
    writes: { db, store: sipaDeposits, operations, now },
    job: () => broadcastJob(sipaDeposits.view.get().records, ADDRESS),
    commits: () => commits,
  }
}

describe("oweSentBroadcast", () => {
  it("replaces the earlier job and its Operation, then owes and lands its own in one write each", async () => {
    const { session, writes, job, commits } = await open()
    const { sipaDeposits, operations } = session
    await sipaDeposits.oweBroadcast(ADDRESS, { ...registration, operationId: "earlier" })
    await operations.begin({
      operationId: "earlier",
      ...broadcastOperation(registration),
      resumable: true,
    })
    operations.release("earlier")

    const before = commits()
    await dropBroadcast(writes, ADDRESS)
    expect(commits()).toBe(before + 1)
    expect(job()).toBeUndefined()
    expect(await operations.get("earlier")).toBeUndefined()

    await oweSentBroadcast(session, ADDRESS, registration, "0xsent")
    expect(commits()).toBe(before + 2)
    const owed = job()
    expect(owed?.state).toBe("sent")
    expect(await operations.get(owed!.operationId!)).toMatchObject({
      state: "sent",
      txHash: "0xsent",
      background: true,
      resumable: true,
    })
    expect(operations.live.get().size).toBe(0)

    await landBroadcast(writes, owed!)
    expect(commits()).toBe(before + 3)
    expect(job()?.state).toBe("landed")
    expect(await operations.get(owed!.operationId!)).toMatchObject({ state: "settled" })
  })

  it.each([
    ["the write fails", { owes: false, failing: true }],
    ["the address already owes a broadcast", { owes: true, failing: false }],
  ])("leaves no Operation when %s", async (_, { owes, failing }) => {
    const { backend, session, job } = await open()
    if (owes) await session.sipaDeposits.oweBroadcast(ADDRESS, registration)
    backend.failing.commits = failing
    const owing = oweSentBroadcast(session, ADDRESS, registration, "0xsent")
    if (failing) await expect(owing).rejects.toThrow()
    else await owing
    backend.failing.commits = false

    expect(job()?.state).toBe(owes ? "queued" : undefined)
    expect(job()?.operationId).toBeUndefined()
    expect(session.operations.view.get().records).toEqual([])
    expect(session.operations.live.get().size).toBe(0)
  })
})
