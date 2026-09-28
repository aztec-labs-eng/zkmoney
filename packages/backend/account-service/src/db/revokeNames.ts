/**
 * Revoke a name grant by its operator-facing id.
 *
 *   DATABASE_URL=... pnpm --silent db:revoke:name -- --id <uuid>
 *
 * Revoked rows stay in the ledger, and the partial unique index then admits a replacement grant for
 * the same name. Ids come from the mint output; without one, revoke by name_hash in psql.
 */

import { parseArgs } from "node:util"

import { createPool } from "./pool.js"

const UUID_SHAPE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

async function main(): Promise<void> {
  const rawArgs = process.argv.slice(2)
  const { values } = parseArgs({
    args: rawArgs[0] === "--" ? rawArgs.slice(1) : rawArgs,
    options: { id: { type: "string" } },
  })

  const id = values.id?.trim()
  if (!id || !UUID_SHAPE.test(id)) throw new Error("pass --id <uuid>")
  if (!process.env.DATABASE_URL?.trim()) throw new Error("DATABASE_URL is required")

  const pool = createPool()
  try {
    const result = await pool.query<{ name_hash: string; already: boolean }>(
      `UPDATE name_grants
       SET revoked_at = COALESCE(revoked_at, now())
       WHERE id = $1
       RETURNING encode(name_hash, 'hex') AS name_hash, used_at IS NOT NULL AS already`,
      [id],
    )
    if (result.rowCount === 0) throw new Error(`no grant with id ${id}`)
    const [row] = result.rows
    process.stderr.write(
      `revoked ${id} (name_hash ${row.name_hash})${
        row.already ? "; it was already claimed" : ""
      }\n`,
    )
  } finally {
    await pool.end()
  }
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : error)
  process.exitCode = 1
})
