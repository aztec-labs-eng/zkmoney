// The open requests the account's contacts sent it, as the bell lists them, and the marks the page
// keeps for them: seen, or cleared.
import {
  memoryBackend,
  memoryStore,
  openDatabase,
  type Database,
} from "@obsidion/front-core/headless"
import { expect, it, vi } from "vitest"
import { openRequestNotices, type ContactAsk } from "../src/app/requestNotices"

const ask = (id: string, ts: number, over: Partial<ContactAsk> = {}): ContactAsk => ({
  id,
  requestId: id,
  tag: "ada",
  amount: "$10.00",
  ts,
  ...over,
})

const ADA = ask("from-ada", 2, { note: "Dinner" })
const BO = ask("from-bo", 1, { tag: "bo" })

/** The notices over `asks`, once they have read the marks `db` keeps. */
async function opened(asks: ContactAsk[], db = openDatabase(memoryBackend())) {
  const source = memoryStore(asks)
  const notices = openRequestNotices(source.readonly, db)
  const off = notices.list.subscribe(() => {})
  await vi.waitFor(() => expect(notices.list.get()).toHaveLength(asks.length))
  return { notices, source, db, off }
}

it("lists each request unread, once it has read the marks it keeps", async () => {
  const { notices, off } = await opened([ADA, BO])
  expect(notices.list.get()).toEqual([
    { ...ADA, read: false },
    { ...BO, read: false },
  ])
  off()
})

it("keeps the requests it marked read, and lists one that arrives after as unread", async () => {
  const db = openDatabase(memoryBackend())
  const first = await opened([ADA], db)
  first.notices.read()
  expect(first.notices.list.get()).toEqual([{ ...ADA, read: true }])
  first.source.set([BO, ADA])
  expect(first.notices.list.get().map(({ id, read }) => [id, read])).toEqual([
    ["from-bo", false],
    ["from-ada", true],
  ])
  first.off()
  await vi.waitFor(async () => expect(await db.get("mobile/requestNotices")).toBeDefined())

  const next = await opened([BO, ADA], db)
  expect(next.notices.list.get().map(({ id, read }) => [id, read])).toEqual([
    ["from-bo", false],
    ["from-ada", true],
  ])
  next.notices.read(["from-bo"])
  expect(next.notices.list.get().every(({ read }) => read)).toBe(true)
  next.off()
})

it("leaves out a request the person cleared, on this page and the next", async () => {
  const db = openDatabase(memoryBackend())
  const first = await opened([ADA, BO], db)
  first.notices.clear(["from-ada"])
  expect(first.notices.list.get().map(({ id }) => id)).toEqual(["from-bo"])
  first.off()
  await vi.waitFor(async () => expect(await db.get("mobile/requestNotices")).toBeDefined())

  const source = memoryStore([ADA, BO])
  const next = openRequestNotices(source.readonly, db)
  const off = next.list.subscribe(() => {})
  await vi.waitFor(() => expect(next.list.get().map(({ id }) => id)).toEqual(["from-bo"]))
  next.clear()
  expect(next.list.get()).toEqual([])
  off()
})

it("drops a request once it is answered, and lists none before the marks are read", async () => {
  const db = openDatabase(memoryBackend())
  const notices = openRequestNotices(memoryStore([ADA]).readonly, db)
  expect(notices.list.get()).toEqual([])
  const { source, notices: live, off } = await opened([ADA, BO], db)
  source.set([BO])
  expect(live.list.get().map(({ id }) => id)).toEqual(["from-bo"])
  off()
})

it("keeps the marks of every open request, and drops those of answered ones when it saves", async () => {
  const db = openDatabase(memoryBackend())
  const many = Array.from({ length: 250 }, (_, i) => ask(`from-${i}`, i))
  const { notices, source, off } = await opened(many, db)
  notices.clear()
  expect(notices.list.get()).toEqual([])
  source.set([...many.slice(1), BO])
  notices.read(["from-bo"])
  await vi.waitFor(async () => {
    const kept = JSON.parse((await db.get("mobile/requestNotices")) ?? "{}")
    expect(kept.read).toEqual(["from-bo"])
    expect(kept.cleared).toHaveLength(249)
    expect(kept.cleared).not.toContain("from-0")
  })
  off()
})

it("starts with no marks when it cannot read the kept ones, and saves none over them", async () => {
  const db = openDatabase(memoryBackend())
  const saved = JSON.stringify({ read: [], cleared: ["from-ada"] })
  await db.write(async (w) => w.put("mobile/requestNotices", saved))
  const unreadable: Database = { ...db, get: () => Promise.reject(new Error("disk")) }
  const { notices, off } = await opened([ADA, BO], unreadable)
  notices.clear(["from-bo"])
  expect(notices.list.get().map(({ id }) => id)).toEqual(["from-ada"])
  await new Promise((resolve) => setTimeout(resolve, 20))
  expect(await db.get("mobile/requestNotices")).toBe(saved)
  off()
})

it("reads marks it cannot parse as none", async () => {
  const db = openDatabase(memoryBackend())
  await db.write(async (w) => w.put("mobile/requestNotices", "{not json"))
  expect((await opened([ADA], db)).notices.list.get()).toEqual([{ ...ADA, read: false }])
  await db.write(async (w) =>
    w.put("mobile/requestNotices", JSON.stringify({ read: [1], cleared: "x" })),
  )
  expect((await opened([ADA], db)).notices.list.get()).toEqual([{ ...ADA, read: false }])
})
