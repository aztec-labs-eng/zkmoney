/**
 * End the past-user paylink offer.
 *
 *   DATABASE_URL=... pnpm --silent db:end:past-user-links
 *
 * Deletes every paylink row, with the address each assigned link holds, so the service keeps no
 * past-user address afterwards. Cancel the unclaimed links with `zkmoney paylink` too:
 * the service no longer knows them.
 */

import { deletePastUserLinks } from "../eligibility/PgPastUserLinkStore.js"
import { createPool } from "./pool.js"

async function main(): Promise<void> {
  if (!process.env.DATABASE_URL?.trim()) throw new Error("DATABASE_URL is required")
  const pool = createPool()
  try {
    const deleted = await deletePastUserLinks(pool)
    process.stderr.write(`deleted ${deleted} links\n`)
  } finally {
    await pool.end()
  }
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : error)
  process.exitCode = 1
})
