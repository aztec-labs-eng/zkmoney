import { describe, expect, it } from "vitest"
import { createMemoryKv, type KvStore } from "../../src/engine/kv"
import {
  createRequests,
  requestTransition,
  type RequestPayments,
  type StoredRequest,
  type StoredStatus,
} from "../../src/engine/requests"
import { memoryStore } from "../../src/engine/store"
import { diskKv } from "./diskKv"

const REQ = "0x" + "0c".repeat(32)
const NO_PAYMENTS: RequestPayments = { rows: [], deposits: [] }

const request = (over: Partial<StoredRequest> = {}): StoredRequest => ({
  id: REQ,
  contactTag: "",
  amount: 1,
  asset: "USDC",
  direction: "outgoing",
  status: "pending",
  createdAt: 0,
  kind: "link",
  ...over,
})

const open = (kv: KvStore = createMemoryKv()) =>
  createRequests({ kv, payments: memoryStore(NO_PAYMENTS).readonly })

const synced = (row: StoredRequest, other: StoredRequest) =>
  requestTransition(row, { type: "sync", row: other }, "pending") ?? row

describe("requests sync", () => {
  it("settles on the same row whichever copy arrives first", () => {
    const statuses: StoredStatus[] = ["pending", "cancelled", "declined", "paid"]
    for (const a of statuses) {
      for (const b of statuses) {
        const hash = a === "paid" ? { fulfillmentTxHash: "0xbb" } : {}
        const left = request({ status: a, remindedAt: 1, createdAt: 5, ...hash })
        const right = request({ status: b, shortLink: "s", remindedAt: 2, createdAt: 3 })
        expect(synced(left, right)).toEqual(synced(right, left))
      }
    }
    expect(synced(request({ status: "cancelled" }), request({ status: "declined" })).status).toBe(
      "declined",
    )
    expect(synced(request({ status: "declined" }), request()).status).toBe("declined")
  })

  it("leaves a row it adds nothing to unchanged", () => {
    const row = request({ status: "declined", remindedAt: 5 })
    expect(requestTransition(row, { type: "sync", row: request() }, "pending")).toBeUndefined()
  })

  it("inserts a copied row, marked synced, and sends only rows changed here", async () => {
    const requests = open()
    await requests.merge([request({ id: "copied" })])
    await requests.add(request({ id: "local" }))

    expect(requests.unsynced().map((r) => r.id)).toEqual(["local"])
    await requests.markSynced(requests.unsynced())
    expect(requests.unsynced()).toEqual([])

    await requests.decline("copied")
    expect(requests.unsynced().map((r) => r.id)).toEqual(["copied"])
  })

  it("brings two devices to the same row, and then has nothing left to send", async () => {
    const phone = open()
    const laptop = open()
    const incoming = request({ direction: "incoming", kind: "contact", contactTag: "maria" })
    await phone.add(incoming)
    await laptop.merge([incoming])
    await phone.markSynced([incoming])

    await phone.cancel(REQ)
    await laptop.decline(REQ)
    const fromPhone = phone.unsynced()
    const fromLaptop = laptop.unsynced()
    await phone.markSynced(fromPhone)
    await laptop.markSynced(fromLaptop)
    await laptop.merge(fromPhone)
    await phone.merge(fromLaptop)

    expect(phone.latest(REQ)?.status).toBe("declined")
    expect(laptop.latest(REQ)).toEqual(phone.latest(REQ))
    expect(phone.unsynced()).toEqual([])
    expect(laptop.unsynced()).toEqual([])
  })

  it("keeps payerApproved on the device that made the payer a contact", async () => {
    const phone = open()
    const laptop = open()
    await phone.add(request({ status: "paid", payerApproved: true }))

    const sent = phone.unsynced()
    expect(sent[0].payerApproved).toBeUndefined()
    await phone.markSynced(sent)
    await laptop.merge([request({ status: "paid", payerApproved: true })])

    expect(laptop.latest(REQ)?.payerApproved).toBeUndefined()
    expect(laptop.unsynced()).toEqual([])
    await laptop.markPayerApproved(REQ)
    expect(laptop.unsynced()).toEqual([])
  })

  it("saves a merged row and its sync mark in one commit", async () => {
    const disk = diskKv()
    const requests = open(disk.kv)
    await requests.ready
    const commits: string[][] = []
    disk.kv.onCommit((ops) => commits.push(ops.map(([key]) => key)))

    await requests.merge([request()])

    expect(commits).toHaveLength(1)
    expect(commits[0].filter((key) => key.endsWith(REQ)).sort()).toEqual([
      `acct/requests/${REQ}`,
      `acct/requestsSynced/${REQ}`,
    ])
  })
})
