/**
 * Seed `name_blocklist` (migration 015) from `seed/reservedNames.ts`. Idempotent — every row is an
 * `ON CONFLICT DO NOTHING` upsert, so re-running only adds names introduced since the last run.
 *
 * Each name is hashed with `composeWireNameHash`, the SAME wire nameHash the client and the oxide
 * Registry use, so a seeded row matches what a real registration attempt produces. That hash is
 * `namehash(`<tag>.<ensDomain>`)`, so it is ENS-domain-specific: pass the domain the target
 * deployment resolves against via `ENS_DOMAIN` (`oxidestaging.eth` on testnet, `zk.money` on
 * mainnet). Seeding the wrong domain writes rows that never match.
 *
 * Run: `DATABASE_URL=... ENS_DOMAIN=zk.money pnpm db:seed:blocklist`
 */

import { createPool } from "./pool.js"
import { composeWireNameHash } from "./seed/wireNameHash.js"
import { isRegistrableTag } from "./seed/tagShape.js"
import { RESERVED_NAME_GROUPS } from "./seed/reservedNames.js"

async function seed(): Promise<void> {
  const ensDomain = (
    process.env.ENS_DOMAIN ??
    process.env.VITE_ENS_DOMAIN ??
    "oxidestaging.eth"
  ).trim()
  if (!ensDomain) throw new Error("ENS_DOMAIN is empty")

  // First reason wins when a name appears in more than one group.
  const byName = new Map<string, string>()
  const invalid: string[] = []
  for (const group of RESERVED_NAME_GROUPS) {
    for (const raw of group.names) {
      const name = raw.trim().toLowerCase()
      // Unregistrable entries would only write rows that can never match.
      if (!isRegistrableTag(name)) {
        invalid.push(raw)
        continue
      }
      if (!byName.has(name)) byName.set(name, group.reason)
    }
  }
  if (invalid.length > 0) {
    console.warn(`skipping ${invalid.length} entries outside the tag shape: ${invalid.join(", ")}`)
  }

  const pool = createPool()
  let inserted = 0
  try {
    for (const [name, reason] of byName) {
      const nameHash = composeWireNameHash(name, ensDomain)
      const result = await pool.query(
        `INSERT INTO name_blocklist (name_hash, reason) VALUES ($1, $2) ON CONFLICT (name_hash) DO NOTHING`,
        [Buffer.from(nameHash.slice(2), "hex"), reason],
      )
      inserted += result.rowCount ?? 0
    }
  } finally {
    await pool.end()
  }

  console.log(
    `blocklist seed (ensDomain=${ensDomain}): ${byName.size} names, ${inserted} inserted, ` +
      `${byName.size - inserted} already present`,
  )
}

seed().catch((err) => {
  console.error(err)
  process.exit(1)
})
