import { describe, expect, it, vi } from "vitest"
import type { RequestSyncContent } from "@obsidion/sdk"
import { createMemoryKv } from "../../src/engine/kv"
import { createRequests, type StoredRequest } from "../../src/engine/requests"
import { memoryStore } from "../../src/engine/store"
import { RequestSync, requestSyncTask } from "../../src/xmtp/RequestSync"

const OWN = "inbox-self"

const request = (over: Partial<StoredRequest> = {}): StoredRequest => ({
  id: "req-1",
  contactTag: "",
  amount: 10,
  asset: "USDC",
  direction: "outgoing",
  status: "pending",
  createdAt: 1,
  kind: "link",
  ...over,
})

const content = (...rows: unknown[]): RequestSyncContent => ({
  version: 1,
  requests: rows as Record<string, unknown>[],
})

const open = () =>
  createRequests({
    kv: createMemoryKv(),
    payments: memoryStore({ rows: [], deposits: [] }).readonly,
  })

const ctx = { signal: new AbortController().signal, woken: false, wake: async () => undefined }

describe("RequestSync", () => {
  it("merges a copy from the account's own inbox, nested fields included", async () => {
    const requests = open()
    const row = request({ sipaPreimage: { intentHash: "0x1", recovery: "0x2" }, shortLink: "s" })
    const sync = new RequestSync(requests, () => OWN)

    expect(await sync.process({ content: content(row), senderInboxId: OWN })).toEqual({
      status: "accepted",
      merged: 1,
    })
    expect(requests.latest("req-1")).toEqual(row)
  })

  it("ignores a copy from another inbox, or with no sender", async () => {
    const requests = open()
    const sync = new RequestSync(requests, () => OWN)
    const ignored = { status: "ignored", reason: "not-own-inbox" }

    expect(await sync.process({ content: content(request()), senderInboxId: "other" })).toEqual(
      ignored,
    )
    expect(await sync.process({ content: content(request()) })).toEqual(ignored)
    expect(requests.latest("req-1")).toBeUndefined()
  })

  it("skips invalid rows, and defers when the merge fails", async () => {
    const requests = open()
    const sync = new RequestSync(requests, () => OWN)
    const mixed = content({ id: "bad", status: "lost" }, request())

    expect(await sync.process({ content: mixed, senderInboxId: OWN })).toEqual({
      status: "accepted",
      merged: 1,
    })
    const failing = new RequestSync({ merge: () => Promise.reject(new Error("disk")) }, () => OWN)
    expect(await failing.process({ content: mixed, senderInboxId: OWN })).toEqual({
      status: "deferred",
      reason: "store-write-failure",
    })
  })
})

describe("requestSyncTask", () => {
  it("sends unsynced rows in batches of 50 and marks each batch once sent", async () => {
    const requests = open()
    for (let i = 0; i < 51; i++) await requests.add(request({ id: `r${i}` }))
    const send = vi.fn(async () => "m")
    const task = requestSyncTask({ requests, sender: () => ({ sendRequestSync: send }) })

    await task.run(ctx)
    await task.run(ctx)

    expect(send.mock.calls.map(([c]) => c.requests.length)).toEqual([50, 1])
    expect(requests.unsynced()).toEqual([])
  })

  it("sends nothing without a live sender, and keeps rows a failed send missed", async () => {
    const requests = open()
    await requests.add(request())
    await requestSyncTask({ requests, sender: () => null }).run(ctx)
    expect(requests.unsynced()).toHaveLength(1)

    const offline = { sendRequestSync: () => Promise.reject(new Error("offline")) }
    await expect(requestSyncTask({ requests, sender: () => offline }).run(ctx)).rejects.toThrow(
      "offline",
    )
    expect(requests.unsynced()).toHaveLength(1)
  })
})
