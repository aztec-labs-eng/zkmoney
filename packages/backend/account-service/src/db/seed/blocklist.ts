import type pg from "pg"

import { resolveProfileConfig } from "../../profileBoot.js"
import { RESERVED_NAME_GROUPS } from "./reservedNames.js"
import { isRegistrableTag } from "./tagShape.js"
import { composeWireNameHash } from "./wireNameHash.js"

export interface BlocklistSeedResult {
  names: number
  inserted: number
  skipped: string[]
}

export async function seedBlocklist(
  pool: pg.Pool,
  ensDomain: string,
): Promise<BlocklistSeedResult> {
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

export async function resolveBlocklistDomain(env: NodeJS.ProcessEnv): Promise<string | undefined> {
  const explicit = env.ENS_DOMAIN?.trim()
  if (explicit) return explicit
  if (!env.CONFIG_PROFILE_URL) return undefined
  const resolved = await resolveProfileConfig(env, {
    readRegistrationController: async () => undefined,
  })
  return resolved.ensDomain
}
