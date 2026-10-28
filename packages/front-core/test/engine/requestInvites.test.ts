import { describe, expect, it } from "vitest"
import { openDatabase } from "../../src/engine/database"
import { memoryBackend } from "../../src/engine/memoryBackend"
import { createRequests, requestTransition, type StoredRequest } from "../../src/engine/requests"
import { memoryStore } from "../../src/engine/store"

const invite = (over: Partial<StoredRequest> = {}): StoredRequest => ({
  id: "pot-invite-d1-bob",
  contactTag: "bob",
  amount: 0,
  asset: "DAI",
  direction: "outgoing",
  status: "pending",
  createdAt: 0,
  kind: "contact",
  amountAtomic: "0",
  invite: "split-pot",
  ...over,
})

const groupRow = (over: Partial<StoredRequest> = {}) =>
  invite({
    id: "pot-link-d1",
    contactTag: "alice",
    direction: "incoming",
    potKind: "group",
    link: "https://w/g#v1",
    ...over,
  })

async function open() {
  const payments = memoryStore({ rows: [], deposits: [], loaded: true, failed: false })
  const requests = createRequests({
    db: openDatabase(memoryBackend()),
    payments: payments.readonly,
  })
  await requests.ready
  return requests
}

describe("pot and group invites", () => {
  it("records a join with the joiner's key and address, once", async () => {
    const requests = await open()
    await requests.add(invite())
    const patch = { signingPubkey: "0x" + "ab".repeat(64), joinerL2Address: "0x" + "01".repeat(32) }
    expect(await requests.accept("pot-invite-d1-bob", patch)).toEqual({ applied: true })
    expect(await requests.get("pot-invite-d1-bob")).toMatchObject({ status: "accepted", ...patch })
    expect(await requests.accept("pot-invite-d1-bob")).toEqual({ applied: false })
    expect(await requests.decline("pot-invite-d1-bob")).toEqual({ applied: false })
  })

  it("never joins a declined or cancelled invite", () => {
    for (const status of ["declined", "cancelled"] as const) {
      expect(requestTransition(invite({ status }), { type: "accept" }, status)).toBeUndefined()
    }
  })

  it("takes a group's newer roster link only from its own requester", async () => {
    const requests = await open()
    await requests.add(groupRow())
    expect(await requests.replaceGroupLink("pot-link-d1", "mallory", "https://w/g#evil")).toEqual({
      applied: false,
    })
    expect(await requests.replaceGroupLink("pot-link-d1", "Alice", "https://w/g#v2")).toEqual({
      applied: true,
    })
    expect((await requests.get("pot-link-d1"))?.link).toBe("https://w/g#v2")
    expect(await requests.replaceGroupLink("pot-link-d1", "alice", "https://w/g#v2")).toEqual({
      applied: false,
    })
  })

  it("leaves a pot's link row alone", () => {
    const row = groupRow({ potKind: "pot" })
    const event = { type: "groupLink", requesterTag: "alice", link: "https://w/p#v2" } as const
    expect(requestTransition(row, event, "pending")).toBeUndefined()
  })
})
