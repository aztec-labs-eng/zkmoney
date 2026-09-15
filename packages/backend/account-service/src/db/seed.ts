/**
 * Seed `name_blocklist` (migration 015) by hand. Rollouts do this already: `migrate.ts` seeds after
 * the migrations under the deployment's own wire domain. This entry is for a database being
 * prepared before its first roll, or a local one.
 *
 * Run: `DATABASE_URL=... ENS_DOMAIN=oxidestaging.eth pnpm db:seed:blocklist`, or point
 * `CONFIG_PROFILE_URL` (+ `CONFIG_EXPECTED_PROFILE_ID`, `NETWORK`) at the deployment's profile to
 * take the domain it pins. Refuses to run without one, since rows under the wrong domain never
 * match a claim.
 */

import { createPool } from "./pool.js"
import { resolveBlocklistDomain, seedBlocklist } from "./seed/blocklist.js"

async function main(): Promise<void> {
  const ensDomain = await resolveBlocklistDomain(process.env)
  if (!ensDomain) {
    throw new Error(
      "blocklist seed: set ENS_DOMAIN, or CONFIG_PROFILE_URL for a profile whose manifest pins one",
    )
  }
  const pool = createPool()
  try {
    const { names, inserted, skipped } = await seedBlocklist(pool, ensDomain)
    if (skipped.length > 0) {
      console.warn(
        `skipping ${skipped.length} entries outside the tag shape: ${skipped.join(", ")}`,
      )
    }
    console.log(
      `blocklist seed (ensDomain=${ensDomain}): ${names} names, ${inserted} inserted, ${
        names - inserted
      } already present`,
    )
  } finally {
    await pool.end()
  }
}

main().catch((err) => {
  console.error(err)
  process.exit(1)
})
