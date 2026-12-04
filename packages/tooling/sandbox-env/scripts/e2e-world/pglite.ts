// Account-service's Postgres for an E2E world, in process: PGlite (Postgres compiled to wasm), so the service's
// own SQL and migrations run unchanged with no server. One migrated template per process; each world loads a copy.
import { readdirSync, readFileSync } from "node:fs"
import { join } from "node:path"
import { PGlite, types } from "@electric-sql/pglite"

const ACCOUNT_SERVICE = join(import.meta.dirname, "../../../../backend/account-service")

/** What node-postgres hands back, which the service's stores read: int8 and numeric as strings, bytea as a Buffer. */
const parsers = {
  [types.INT8]: (value: string) => value,
  [types.NUMERIC]: (value: string) => value,
  [types.BYTEA]: (value: string) =>
    Buffer.from(value.startsWith("\\x") ? value.slice(2) : value, "hex"),
}

interface QueryResult {
  rows: unknown[]
  rowCount: number
  fields: { name: string }[]
}

/** One serialized PGlite connection behind node-postgres's Pool surface (query, connect/release, end). */
export class PglitePool {
  private queue: Promise<void> = Promise.resolve()

  constructor(readonly db: PGlite) {}

  /** Holds the connection until the returned release runs, as a checked-out pg client does. */
  private acquire(): Promise<() => void> {
    let release!: () => void
    const held = new Promise<void>((done) => (release = done))
    const turn = this.queue.then(() => release)
    this.queue = this.queue.then(() => held)
    return turn
  }

  private async run(
    text: string | { text: string; values?: unknown[] },
    values?: unknown[],
  ): Promise<QueryResult> {
    const sql = typeof text === "string" ? text : text.text
    const params = typeof text === "string" ? values : text.values
    if (!params?.length && /;\s*\S/.test(sql.trim().replace(/;\s*$/, ""))) {
      const results = await this.db.exec(sql, { parsers })
      const last = results.at(-1)
      return {
        rows: last?.rows ?? [],
        rowCount: last?.affectedRows ?? last?.rows.length ?? 0,
        fields: last?.fields ?? [],
      }
    }
    const result = await this.db.query(sql, params as unknown[], { parsers })
    return {
      rows: result.rows,
      rowCount: result.affectedRows ?? result.rows.length,
      fields: result.fields,
    }
  }

  async query(
    text: string | { text: string; values?: unknown[] },
    values?: unknown[],
  ): Promise<QueryResult> {
    const release = await this.acquire()
    try {
      return await this.run(text, values)
    } finally {
      release()
    }
  }

  async connect() {
    const release = await this.acquire()
    let released = false
    return {
      query: (text: string | { text: string; values?: unknown[] }, values?: unknown[]) =>
        this.run(text, values),
      release: () => {
        if (released) return
        released = true
        release()
      },
      // An in-process database has no connection to drop, so a client never emits `error`.
      on: () => {},
      removeListener: () => {},
    }
  }

  on(): this {
    return this
  }

  async end(): Promise<void> {}
}

let template: Promise<Blob> | undefined

/** account-service's schema and blocklist, migrated once in this process and dumped for every world to load. */
function migratedTemplate(ensDomain: string): Promise<Blob> {
  return (template ??= (async () => {
    const db = await PGlite.create()
    const pool = new PglitePool(db)
    const dir = join(ACCOUNT_SERVICE, "src/db/migrations")
    // A fresh database has no traffic to build an index alongside; PGlite runs each file as one block, which
    // CONCURRENTLY cannot be part of.
    for (const file of readdirSync(dir)
      .filter((f) => f.endsWith(".sql"))
      .sort())
      await db.exec(readFileSync(join(dir, file), "utf8").replace(/\bCONCURRENTLY\b/g, ""))
    const { seedBlocklist } = await import(
      "../../../../backend/account-service/src/db/seed/blocklist.js"
    )
    await seedBlocklist(pool as never, ensDomain)
    const dump = await db.dumpDataDir("none")
    await db.close()
    return dump
  })())
}

/** A fresh account-service database for one world. */
export async function accountServiceDatabase(ensDomain: string): Promise<PglitePool> {
  const db = await PGlite.create({ loadDataDir: await migratedTemplate(ensDomain) })
  return new PglitePool(db)
}
