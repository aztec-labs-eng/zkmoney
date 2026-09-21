// Eligibility domain state. The tree file below is the single trust anchor: GET
// /api/eligibility/tree hands the client that tree's leaf hashes (from which it checks addresses
// and builds Merkle paths locally, so no address ever reaches this server, and the download names
// none either), and POST /api/eligibility/claim (src/api/app.ts) only verifies proofs against the
// same tree's root. Regenerating the tree (pnpm generate:eligibility-tree) and redeploying rotates
// the one valid root for both sides at once.

import { randomUUID } from "node:crypto"
import { toHex, type Hex } from "viem"
import {
  ELIGIBLE_ADDRESS_CATEGORY_ID,
  type EligibleAddressCategoryId,
} from "../../lib/eligibility/constants"
import { treeLeafBytes, type EligibleAddressTreeJson } from "../../lib/eligibility/tree"
import { FIELD_BYTES } from "../../lib/eligibility/wire"
import treeJson from "../../lib/eligibility/data/eligible-addresses-tree.json"
import { dbGet, type Db } from "./db"

export const ELIGIBILITY_TREE = treeJson as EligibleAddressTreeJson

/** The only Merkle root a submitted proof is accepted against. */
export const ELIGIBILITY_ROOT: Hex = toHex(BigInt(ELIGIBILITY_TREE.root), { size: 32 })

/** GET /api/eligibility/tree's body: the tree's sorted leaf hashes, 32 big-endian bytes each. */
export const ELIGIBILITY_LEAVES: ArrayBuffer = treeLeafBytes(ELIGIBILITY_TREE).buffer

if (ELIGIBILITY_LEAVES.byteLength !== ELIGIBILITY_TREE.leafCount * FIELD_BYTES) {
  throw new Error("eligibility tree leafCount does not match its packed leaves")
}

/** True when inserted; false when this (category, nullifier) was already claimed. */
export async function insertClaim(
  db: Db,
  claim: { userId: string; category: number; nullifier: string; merkleRoot: string; proof: string },
): Promise<boolean> {
  const id = randomUUID()
  if (db.kind === "sqlite") {
    const res = db.database
      .prepare(
        `insert into "eligibility_claim" ("id", "user_id", "category", "nullifier", "merkle_root", "proof", "created_at")
         values (?, ?, ?, ?, ?, ?, ?) on conflict ("category", "nullifier") do nothing`,
      )
      .run(
        id,
        claim.userId,
        claim.category,
        claim.nullifier,
        claim.merkleRoot,
        claim.proof,
        new Date().toISOString(),
      )
    return res.changes > 0
  }
  const res = await db.pool.query(
    `insert into "eligibility_claim" ("id", "user_id", "category", "nullifier", "merkle_root", "proof", "created_at")
     values ($1, $2, $3, $4, $5, $6, now()) on conflict ("category", "nullifier") do nothing`,
    [id, claim.userId, claim.category, claim.nullifier, claim.merkleRoot, claim.proof],
  )
  return (res.rowCount ?? 0) > 0
}

/** True when this (category, nullifier) pair is already burned. */
export async function claimExists(db: Db, category: number, nullifier: string): Promise<boolean> {
  const row = await dbGet<{ one: number }>(
    db,
    `select 1 as "one" from "eligibility_claim" where "category" = ? and "nullifier" = ?`,
    [category, nullifier],
  )
  return row !== null
}

// Per-category boolean flag on the user row, set when a verified proof awards the category.
const USER_FLAG_COLUMN: Record<EligibleAddressCategoryId, string> = {
  [ELIGIBLE_ADDRESS_CATEGORY_ID.ZKMONEY_USER]: "past_zkmoney_user",
  [ELIGIBLE_ADDRESS_CATEGORY_ID.AZTEC_TOKEN_SALE_PARTICIPANT]: "aztec_token_sale_participant",
}

export async function setUserCategoryFlag(
  db: Db,
  userId: string,
  category: EligibleAddressCategoryId,
): Promise<void> {
  const column = USER_FLAG_COLUMN[category]
  if (db.kind === "sqlite") {
    db.database.prepare(`update "user" set "${column}" = 1 where "id" = ?`).run(userId)
    return
  }
  await db.pool.query(`update "user" set "${column}" = true where "id" = $1`, [userId])
}

export async function claimedCategories(db: Db, userId: string): Promise<number[]> {
  if (db.kind === "sqlite") {
    const rows = db.database
      .prepare(`select "category" from "eligibility_claim" where "user_id" = ?`)
      .all(userId) as { category: number }[]
    return rows.map((r) => r.category)
  }
  const res = await db.pool.query(
    `select "category" from "eligibility_claim" where "user_id" = $1`,
    [userId],
  )
  return (res.rows as { category: number }[]).map((r) => r.category)
}
