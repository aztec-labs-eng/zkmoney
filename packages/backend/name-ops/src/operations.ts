import type { PoolClient } from "pg"

import { BatchValidationError } from "./schema.js"

export interface HashedBlocklistItem {
  nameHash: string
  reason: string
}

export interface HashedGrantAddItem {
  id: string
  nameHash: string
  tokenHash: string
}

export interface HashedGrantRevokeItem {
  id: string
  nameHash: string
}

export async function addBlocklist(
  client: PoolClient,
  items: readonly HashedBlocklistItem[],
): Promise<{ inserted: number; alreadyPresent: number }> {
  assertUniqueHashes(items.map((item) => item.nameHash))
  const hashes = items.map((item) => item.nameHash)
  const existing = await client.query<{ name_hash: string; reason: string | null }>(
    `SELECT encode(blocklist.name_hash, 'hex') AS name_hash, blocklist.reason
       FROM name_blocklist AS blocklist
       JOIN unnest($1::text[]) AS requested(hash_hex)
         ON blocklist.name_hash = decode(requested.hash_hex, 'hex')`,
    [hashes],
  )
  const existingByHash = new Map(existing.rows.map((row) => [row.name_hash, row.reason]))

  for (const item of items) {
    const existingReason = existingByHash.get(item.nameHash)
    if (existingByHash.has(item.nameHash) && existingReason !== item.reason) {
      throw new BatchValidationError("blocklist batch conflicts with an existing reason")
    }
  }

  const additions = items.filter((item) => !existingByHash.has(item.nameHash))
  if (additions.length > 0) {
    await client.query(
      `INSERT INTO name_blocklist (name_hash, reason)
       SELECT decode(input.hash_hex, 'hex'), input.reason
         FROM unnest($1::text[], $2::text[]) AS input(hash_hex, reason)`,
      [
        additions.map((item) => item.nameHash),
        additions.map((item) => item.reason),
      ],
    )
  }
  return { inserted: additions.length, alreadyPresent: items.length - additions.length }
}

export async function addGrants(
  client: PoolClient,
  items: readonly HashedGrantAddItem[],
): Promise<{ inserted: number; alreadyPresent: number }> {
  assertUniqueHashes(items.map((item) => item.nameHash))
  const tokenHashes = items.map((item) => item.tokenHash.slice(2))
  const existing = await client.query<{
    id: string
    token_hash: string
    name_hash: string
    revoked_at: Date | null
  }>(
    `SELECT grants.id::text AS id,
            encode(grants.token_hash, 'hex') AS token_hash,
            encode(grants.name_hash, 'hex') AS name_hash,
            grants.revoked_at
       FROM name_grants AS grants
      WHERE grants.id = ANY($1::uuid[])
         OR grants.token_hash IN (
              SELECT decode(value, 'hex') FROM unnest($2::text[]) AS tokens(value)
            )
         OR (
              grants.revoked_at IS NULL
              AND grants.name_hash IN (
                SELECT decode(value, 'hex') FROM unnest($3::text[]) AS names(value)
              )
            )`,
    [
      items.map((item) => item.id),
      tokenHashes,
      items.map((item) => item.nameHash),
    ],
  )

  const replayedIds = new Set<string>()
  for (const row of existing.rows) {
    const exact = items.find(
      (item) =>
        item.id === row.id &&
        item.tokenHash.slice(2) === row.token_hash &&
        item.nameHash === row.name_hash,
    )
    if (!exact || row.revoked_at !== null) {
      throw new BatchValidationError("grant batch conflicts with existing grant state")
    }
    replayedIds.add(exact.id)
  }

  const additions = items.filter((item) => !replayedIds.has(item.id))
  if (additions.length > 0) {
    await client.query(
      `INSERT INTO name_grants (id, token_hash, name_hash)
       SELECT input.id, decode(input.token_hash, 'hex'), decode(input.name_hash, 'hex')
         FROM unnest($1::uuid[], $2::text[], $3::text[]) AS input(id, token_hash, name_hash)`,
      [
        additions.map((item) => item.id),
        additions.map((item) => item.tokenHash.slice(2)),
        additions.map((item) => item.nameHash),
      ],
    )
  }
  return { inserted: additions.length, alreadyPresent: replayedIds.size }
}

export async function revokeGrants(
  client: PoolClient,
  items: readonly HashedGrantRevokeItem[],
): Promise<{ revoked: number; alreadyRevoked: number }> {
  const ids = items.map((item) => item.id)
  const existing = await client.query<{ id: string; name_hash: string; revoked_at: Date | null }>(
    `SELECT id::text AS id, encode(name_hash, 'hex') AS name_hash, revoked_at
       FROM name_grants
      WHERE id = ANY($1::uuid[])`,
    [ids],
  )
  const rowsById = new Map(existing.rows.map((row) => [row.id, row]))
  for (const item of items) {
    const row = rowsById.get(item.id)
    if (!row || row.name_hash !== item.nameHash) {
      throw new BatchValidationError("grant revocation does not match existing grant state")
    }
  }

  const liveIds = items
    .filter((item) => rowsById.get(item.id)?.revoked_at === null)
    .map((item) => item.id)
  if (liveIds.length > 0) {
    await client.query(`UPDATE name_grants SET revoked_at = now() WHERE id = ANY($1::uuid[])`, [
      liveIds,
    ])
  }
  return { revoked: liveIds.length, alreadyRevoked: items.length - liveIds.length }
}

function assertUniqueHashes(hashes: readonly string[]): void {
  if (new Set(hashes).size !== hashes.length) {
    throw new BatchValidationError("batch contains colliding name hashes")
  }
}
