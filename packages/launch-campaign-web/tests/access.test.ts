import { DatabaseSync } from "node:sqlite"
import { describe, expect, it } from "vitest"
import {
  formatAccessResult,
  grantAccess,
  listQueue,
  parseAccessArgs,
  runAccess,
} from "../src/api/access"
import type { Db } from "../src/api/db"
import { migrate } from "../src/api/migrate"

type SqliteDb = Db & { kind: "sqlite" }

async function queueDb(handles: string[]): Promise<SqliteDb> {
  const db: SqliteDb = { kind: "sqlite", database: new DatabaseSync(":memory:") }
  await migrate(db)
  const insert = db.database.prepare(
    `insert into "user" ("id", "name", "sign_in_identifier", "handle", "email_verified", "created_at", "updated_at")
     values (?, ?, ?, ?, 0, ?, ?)`,
  )
  handles.forEach((handle, i) => {
    const at = new Date(Date.UTC(2099, 0, 1 + i)).toISOString()
    insert.run(`id-${handle}`, handle, `${handle}@x.invalid`, handle, at, at)
  })
  return db
}

function grantedIds(db: SqliteDb): string[] {
  return (
    db.database
      .prepare('select "id" from "user" where "access_granted_at" is not null order by "id"')
      .all() as { id: string }[]
  ).map((row) => row.id)
}

const setPoints = (db: SqliteDb, handle: string, points: number) =>
  db.database.prepare('update "user" set "points" = ? where "id" = ?').run(points, `id-${handle}`)

const target = (handle: string) => ({ id: `id-${handle}`, handle })

describe("listQueue", () => {
  it("lists queued users in queue order, positions closing up around granted rows", async () => {
    const db = await queueDb(["alice", "bob", "carol", "dave"])
    setPoints(db, "carol", 150)
    await grantAccess(db, { handles: ["bob"] }, { apply: true })

    expect(await listQueue(db, 1)).toEqual({
      total: 3,
      page: 1,
      pageSize: 50,
      entries: [
        { position: 1, handle: "alice", points: 0, signedUpAt: "2099-01-01T00:00:00.000Z" },
        { position: 2, handle: "carol", points: 150, signedUpAt: "2099-01-03T00:00:00.000Z" },
        { position: 3, handle: "dave", points: 0, signedUpAt: "2099-01-04T00:00:00.000Z" },
      ],
    })
  })

  it("pages", async () => {
    const db = await queueDb(
      Array.from({ length: 52 }, (_, i) => `u${String(i + 1).padStart(2, "0")}`),
    )
    const page = await listQueue(db, 2)
    expect(page.total).toBe(52)
    expect(page.entries.map((e) => [e.position, e.handle])).toEqual([
      [51, "u51"],
      [52, "u52"],
    ])
    expect(await runAccess(db, ["list", "--page", "3"])).toBe("queued 52, page 3/2")
  })
})

describe("grantAccess", () => {
  it("previews without writing", async () => {
    const db = await queueDb(["alice", "bob", "carol"])
    expect(await grantAccess(db, { next: 2 }, { apply: false })).toEqual({
      applied: false,
      granted: [target("alice"), target("bob")],
      alreadyGranted: [],
    })
    expect(await runAccess(db, ["grant", "--next", "2"])).toBe(
      "would grant 2 users (re-run with --apply)\n  alice\n  bob",
    )
    expect(grantedIds(db)).toEqual([])
  })

  it("applies to exactly the reported rows; the next batch follows in queue order", async () => {
    const db = await queueDb(["alice", "bob", "carol", "dave"])
    setPoints(db, "carol", 150)

    expect(await grantAccess(db, { next: 2 }, { apply: true })).toEqual({
      applied: true,
      granted: [target("alice"), target("carol")],
      alreadyGranted: [],
    })
    expect(grantedIds(db)).toEqual(["id-alice", "id-carol"])

    expect((await grantAccess(db, { next: 1 }, { apply: true })).granted).toEqual([target("bob")])
    expect((await listQueue(db, 1)).entries.map((e) => e.handle)).toEqual(["dave"])
  })

  it("grants by handle in any spelling and skips already-granted handles on re-run", async () => {
    const db = await queueDb(["alice", "bob", "carol"])
    const selector = { handles: ["@Alice", "carol.zk.money", "ALICE"] }

    expect(await grantAccess(db, selector, { apply: true })).toEqual({
      applied: true,
      granted: [target("alice"), target("carol")],
      alreadyGranted: [],
    })
    expect(await grantAccess(db, selector, { apply: true })).toEqual({
      applied: true,
      granted: [],
      alreadyGranted: [target("alice"), target("carol")],
    })
    expect(grantedIds(db)).toEqual(["id-alice", "id-carol"])
  })

  it("writes nothing when a handle matches no user or several", async () => {
    const db = await queueDb(["alice", "Eve", "eve"])
    await expect(
      grantAccess(db, { handles: ["alice", "nobody"] }, { apply: true }),
    ).rejects.toThrow("nobody: 0 users match")
    await expect(grantAccess(db, { handles: ["eve"] }, { apply: true })).rejects.toThrow(
      "eve: 2 users match",
    )
    expect(grantedIds(db)).toEqual([])
  })

  it("takes a transaction-scoped advisory lock on postgres before selecting", async () => {
    const queries: string[] = []
    const client = {
      query: async (sql: string) => {
        queries.push(sql)
        return { rows: [], rowCount: 0 }
      },
      release() {},
    }
    const db = { kind: "postgres", pool: { connect: async () => client } } as unknown as Db

    await grantAccess(db, { next: 1 }, { apply: true })

    expect(queries.slice(0, 2)).toEqual(["begin", "select pg_advisory_xact_lock(727002)"])
    expect(queries.at(-1)).toBe("commit")
  })
})

describe("parseAccessArgs", () => {
  it("parses list and grant", () => {
    expect(parseAccessArgs(["list"])).toEqual({ command: "list", page: 1 })
    expect(parseAccessArgs(["list", "--page", "3"])).toEqual({ command: "list", page: 3 })
    expect(parseAccessArgs(["grant", "--next", "5"])).toEqual({
      command: "grant",
      selector: { next: 5 },
      apply: false,
    })
    expect(parseAccessArgs(["grant", "--handles", "a, @b ,c.zk.money", "--apply"])).toEqual({
      command: "grant",
      selector: { handles: ["a", "@b", "c.zk.money"] },
      apply: true,
    })
  })

  it("rejects usage errors", () => {
    for (const argv of [
      [],
      ["nuke"],
      ["list", "--page", "0"],
      ["list", "--page", "0x10"],
      ["grant"],
      ["grant", "--handles", ""],
      ["grant", "--next", "2", "--handles", "a"],
      ["grant", "--next", "0"],
      ["grant", "--next", "1.5"],
      ["grant", "--next", "1e3"],
      ["grant", "--next", "x"],
    ]) {
      expect(() => parseAccessArgs(argv), argv.join(" ")).toThrow(/^usage:/)
    }
    for (const argv of [
      ["list", "--apply"],
      ["grant", "--page", "2"],
      ["grant", "--next", "1", "extra"],
    ]) {
      expect(() => parseAccessArgs(argv), argv.join(" ")).toThrow(/option|argument/i)
    }
  })
})

describe("formatAccessResult", () => {
  it("prints the queue page and the grant outcome", () => {
    expect(
      formatAccessResult({
        command: "list",
        total: 120,
        page: 2,
        pageSize: 50,
        entries: [
          { position: 51, handle: null, points: 1250, signedUpAt: "2099-02-20T00:00:00.000Z" },
        ],
      }),
    ).toBe("queued 120, page 2/3\n   51  -                   1250  2099-02-20")

    expect(
      formatAccessResult({
        command: "grant",
        applied: true,
        granted: [target("alice"), { id: "id-x", handle: null }],
        alreadyGranted: [target("bob")],
      }),
    ).toBe("granted 2 users\n  alice\n  id-x\nalready granted: bob\nhandles: alice")

    expect(
      formatAccessResult({
        command: "grant",
        applied: false,
        granted: [target("alice")],
        alreadyGranted: [],
      }),
    ).toBe("would grant 1 user (re-run with --apply)\n  alice")
  })
})
