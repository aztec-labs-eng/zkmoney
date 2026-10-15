/**
 * Load the nullifiers the campaign burned, so a past user who claimed there cannot claim again.
 *
 *   DATABASE_URL=... pnpm --silent db:import:eligibility -- --csv <file>
 *
 * Each line is `category,nullifier`, the nullifier in 0x hex; a `category,nullifier` header is
 * skipped. Rows already present are left as they are, so the import can run again.
 */

import { readFileSync } from "node:fs"
import { parseArgs } from "node:util"

import { PgEligibilityClaimStore } from "../eligibility/PgEligibilityClaimStore.js"
import { createPool } from "./pool.js"

const ROW = /^(\d+),(0x[0-9a-fA-F]{1,64})$/

async function main(): Promise<void> {
  const rawArgs = process.argv.slice(2)
  const { values } = parseArgs({
    args: rawArgs[0] === "--" ? rawArgs.slice(1) : rawArgs,
    options: { csv: { type: "string" } },
  })
  if (!values.csv) throw new Error("pass --csv <file>")
  if (!process.env.DATABASE_URL?.trim()) throw new Error("DATABASE_URL is required")

  const lines = readFileSync(values.csv, "utf-8").split("\n")
  const claims = lines.flatMap((raw, i) => {
    const line = raw.trim()
    if (!line || line === "category,nullifier") return []
    const match = ROW.exec(line)
    if (!match) throw new Error(`${values.csv}:${i + 1}: expected category,nullifier: ${line}`)
    return [{ category: Number(match[1]), nullifier: BigInt(match[2]!) }]
  })

  const pool = createPool()
  try {
    const added = await new PgEligibilityClaimStore(pool).importClaims(claims)
    process.stderr.write(`imported ${added} of ${claims.length} claims\n`)
  } finally {
    await pool.end()
  }
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : error)
  process.exitCode = 1
})
