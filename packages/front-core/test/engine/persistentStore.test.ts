import { describe, expect, it, vi } from "vitest"
import {
  commitAll,
  commitWithCursor,
  decodeRecord,
  encodeRecord,
  keyWrites,
  persistentStore,
} from "../../src/engine/persistentStore"
import { createMemoryKv, type KvOp, type KvStore } from "../../src/engine/kv"

type Row = { n: number; big?: bigint }

const spec = (over: Partial<Parameters<typeof persistentStore<Row>>[1]> = {}) => ({
  scope: "acct",
  name: "rows",
  version: 1,
  kind: "authoritative" as const,
  ...over,
})

/** A memory store whose commits wait for `release`, counting how many each kind of write made. */
function gatedKv() {
  const inner = createMemoryKv()
  const commits: KvOp[][] = []
  let release!: () => void
  let fail!: (e: unknown) => void
  const kv: KvStore = {
    ...inner,
    setItem: vi.fn(inner.setItem),
    removeItem: vi.fn(inner.removeItem),
    commitTransaction(ops) {
      commits.push([...ops])
      return new Promise((resolve, reject) => {
        release = () => void inner.commitTransaction(ops).then(resolve)
        fail = reject
      })
    },
  }
  return { kv, inner, commits, release: () => release(), fail: (e: unknown) => fail(e) }
}

describe("record codec", () => {
  it("keeps bigints exact", () => {
    const value = { big: 2n ** 200n, list: [1n], plain: { $bigint: 1, other: true } }
    expect(decodeRecord(encodeRecord(value))).toEqual(value)
  })
})

describe("persistentStore", () => {
  it("keeps one key per record and the version in meta", async () => {
    const entries = new Map<string, string>()
    const kv = createMemoryKv(entries)
    const rows = persistentStore<Row>(kv, spec())
    await rows.ready
    rows.put("a", { n: 1, big: 5n })
    expect(entries.get("acct/meta/rows")).toBe("1")
    expect(decodeRecord(entries.get("acct/rows/a")!)).toEqual({ n: 1, big: 5n })
    expect(persistentStore<Row>(kv, spec()).get("a")).toEqual({ n: 1, big: 5n })
  })

  it("migrates once at open, in one transaction with the new version", async () => {
    const kv = createMemoryKv()
    const v1 = persistentStore<Row>(kv, spec())
    v1.put("a", { n: 1 })
    v1.put("b", { n: 2 })
    const migrate = vi.fn((from: number | undefined, saved: ReadonlyMap<string, unknown>) => ({
      records: [...saved]
        .filter(([id]) => id !== "b")
        .map(([id, r]) => [id, { n: (r as Row).n * 10 }] as const),
      ops: [["legacy", null]] as KvOp[],
    }))
    kv.setItem("legacy", "x")
    const commit = vi.spyOn(kv, "commitTransaction")
    const v2 = persistentStore<Row>(kv, spec({ version: 2, migrate }))
    await v2.ready
    expect(migrate).toHaveBeenCalledWith(1, expect.any(Map), kv)
    expect(commit).toHaveBeenCalledTimes(1)
    expect([...v2.records.get()]).toEqual([["a", { n: 10 }]])
    expect(kv.getItem("acct/rows/b")).toBeNull()
    expect(kv.getItem("legacy")).toBeNull()
    persistentStore<Row>(kv, spec({ version: 2, migrate }))
    expect(migrate).toHaveBeenCalledTimes(1)
  })

  it("starts a cache empty on a version change", async () => {
    const kv = createMemoryKv()
    persistentStore<Row>(kv, spec({ kind: "cache" })).put("a", { n: 1 })
    const next = persistentStore<Row>(kv, spec({ kind: "cache", version: 2 }))
    await next.ready
    expect(next.records.get().size).toBe(0)
    expect(kv.keys()).toEqual(["acct/meta/rows"])
  })

  it("refuses an authoritative version change it cannot migrate", () => {
    const kv = createMemoryKv()
    persistentStore<Row>(kv, spec())
    expect(() => persistentStore<Row>(kv, spec({ version: 2 }))).toThrow(/no migration/)
  })

  it("saves put and remove in the background", () => {
    const { kv, commits } = gatedKv()
    const rows = persistentStore<Row>(kv, spec())
    commits.length = 0
    rows.put("a", { n: 1 })
    rows.remove("a")
    expect(commits).toEqual([])
    expect(kv.setItem).toHaveBeenCalledTimes(1)
    expect(kv.removeItem).toHaveBeenCalledTimes(1)
  })

  it("resolves commit only once the write is durable", async () => {
    const gate = gatedKv()
    const rows = persistentStore<Row>(gate.kv, spec())
    gate.release()
    await rows.ready
    let done = false
    const saving = rows.commit([["a", { n: 1 }]]).then(() => (done = true))
    expect(rows.get("a")).toEqual({ n: 1 })
    await Promise.resolve()
    expect(done).toBe(false)
    gate.release()
    await saving
    expect(gate.inner.getItem("acct/rows/a")).not.toBeNull()
  })

  it("puts records back when a durable commit fails", async () => {
    const gate = gatedKv()
    const rows = persistentStore<Row>(gate.kv, spec())
    gate.release()
    await rows.ready
    rows.put("a", { n: 1 })
    const saving = rows.commit([
      ["a", { n: 2 }],
      ["b", { n: 3 }],
    ])
    gate.fail(new Error("disk"))
    await expect(saving).rejects.toThrow("disk")
    expect(rows.get("a")).toEqual({ n: 1 })
    expect(rows.get("b")).toBeUndefined()
  })

  it("writes only changed records", async () => {
    const { kv } = gatedKv()
    const rows = persistentStore<Row>(kv, spec())
    const row = { n: 1 }
    rows.put("a", row)
    rows.put("a", row)
    expect(kv.setItem).toHaveBeenCalledTimes(1)
    const listener = vi.fn()
    rows.records.subscribe(listener)
    await rows.commit([["a", row]])
    expect(listener).not.toHaveBeenCalled()
  })

  it("saves a stage's records with other keys in one transaction", async () => {
    const kv = createMemoryKv()
    const rows = persistentStore<Row>(kv, spec())
    await rows.ready
    const commit = vi.spyOn(kv, "commitTransaction")
    const staged = rows.stage(() => {
      rows.put("a", { n: 1 })
      rows.put("a", { n: 2 })
    })
    expect(rows.get("a")).toEqual({ n: 2 })
    expect(kv.getItem("acct/rows/a")).toBeNull()
    await commitWithCursor(staged, [["cursor", "9"]])
    expect(commit).toHaveBeenCalledTimes(1)
    expect(commit.mock.calls[0][0]).toEqual([
      ["acct/rows/a", encodeRecord({ n: 2 })],
      ["cursor", "9"],
    ])
  })

  it("keeps neither the records nor the keys of a failed commit, but keeps a later write", async () => {
    const gate = gatedKv()
    const rows = persistentStore<Row>(gate.kv, spec())
    gate.release()
    await rows.ready
    rows.put("kept", { n: 0 })
    const staged = rows.stage(() => {
      rows.put("a", { n: 1 })
      rows.put("b", { n: 2 })
      rows.remove("kept")
    })
    const done = vi.fn()
    const saving = commitAll([{ ...staged, done }, keyWrites(gate.kv, [["cursor", "9"]])])
    rows.put("b", { n: 3 })
    gate.fail(new Error("disk"))
    await expect(saving).rejects.toThrow("disk")
    expect(rows.get("a")).toBeUndefined()
    expect(rows.get("b")).toEqual({ n: 3 })
    expect(rows.get("kept")).toEqual({ n: 0 })
    expect(gate.inner.getItem("cursor")).toBeNull()
    expect(done).not.toHaveBeenCalled()
  })

  it("undoes a stage whose write throws", () => {
    const rows = persistentStore<Row>(createMemoryKv(), spec())
    expect(() =>
      rows.stage(() => {
        rows.put("a", { n: 1 })
        throw new Error("boom")
      }),
    ).toThrow("boom")
    expect(rows.get("a")).toBeUndefined()
  })

  it("refuses writes that span databases", async () => {
    const rows = persistentStore<Row>(createMemoryKv(), spec())
    const staged = rows.stage(() => rows.put("a", { n: 1 }))
    await expect(commitAll([staged, keyWrites(createMemoryKv(), [])])).rejects.toThrow(/span/)
  })
})
