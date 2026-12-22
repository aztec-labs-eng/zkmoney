import { readdirSync, readFileSync } from "node:fs"
import { join } from "node:path"
import { PGlite, types } from "@electric-sql/pglite"

const ACCOUNT_SERVICE = join(import.meta.dirname, "../../../../backend/account-service")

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

export class PglitePool {
  private queue: Promise<void> = Promise.resolve()

  constructor(readonly db: PGlite) {}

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

function migratedTemplate(ensDomain: string): Promise<Blob> {
  return (template ??= (async () => {
    const db = await PGlite.create()
    const pool = new PglitePool(db)
    const dir = join(ACCOUNT_SERVICE, "src/db/migrations")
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

export async function accountServiceDatabase(ensDomain: string): Promise<PglitePool> {
  const db = await PGlite.create({ loadDataDir: await migratedTemplate(ensDomain) })
  return new PglitePool(db)
}
