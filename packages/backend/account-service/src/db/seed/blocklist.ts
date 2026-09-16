import type pg from "pg"

import { resolveProfileConfig } from "../../profileBoot.js"
import { RESERVED_NAME_GROUPS } from "./reservedNames.js"
import { isRegistrableTag } from "./tagShape.js"
import { composeWireNameHash } from "./wireNameHash.js"

export interface BlocklistSeedResult {
  names: number
  inserted: number
  /** Entries outside the registrable tag shape; they never match a claim so no row is written. */
  skipped: string[]
}

/**
 * Upsert every curated name into `name_blocklist` under the given wire domain. Idempotent. The hash
 * is `namehash(<tag>.<ensDomain>)`, so a run only matches claims made against that same domain.
 */
export async function seedBlocklist(
  pool: pg.Pool,
  ensDomain: string,
): Promise<BlocklistSeedResult> {
  // First reason wins when a name appears in more than one group.
  const byName = new Map<string, string>()
  const skipped: string[] = []
  for (const group of RESERVED_NAME_GROUPS) {
    for (const raw of group.names) {
      const name = raw.trim().toLowerCase()
      if (!isRegistrableTag(name)) {
        skipped.push(raw)
        continue
      }
      if (!byName.has(name)) byName.set(name, group.reason)
    }
  }

  let inserted = 0
  for (const [name, reason] of byName) {
    const nameHash = composeWireNameHash(name, ensDomain)
    const result = await pool.query(
      `INSERT INTO name_blocklist (name_hash, reason) VALUES ($1, $2) ON CONFLICT (name_hash) DO NOTHING`,
      [Buffer.from(nameHash.slice(2), "hex"), reason],
    )
    inserted += result.rowCount ?? 0
  }
  return { names: byName.size, inserted, skipped }
}

/**
 * The wire domain to seed under: an explicit `ENS_DOMAIN`, else the one the deployment's config
 * profile pins (the same manifest tuple the service boots from). Undefined when neither is set, or
 * the pinned manifest carries no domain (sandbox).
 */
export async function resolveBlocklistDomain(env: NodeJS.ProcessEnv): Promise<string | undefined> {
  const explicit = env.ENS_DOMAIN?.trim()
  if (explicit && !env.ACCOUNT_DATABASE_SCHEMA) return explicit
  if (!env.CONFIG_PROFILE_URL) return undefined
  // Only the manifest tuple is needed; skip the registry RPC read the service does for its controller.
  const resolved = await resolveProfileConfig(env, {
    readRegistrationController: async () => undefined,
  })
  return resolved.ensDomain
}
