// Eligibility endpoints. The tree JSON below is the single trust anchor: GET /api/eligibility/tree
// hands the exact same tree to the client (which checks addresses and builds Merkle paths locally,
// so no address ever reaches this server), and POST /api/eligibility/claim only verifies proofs
// against that tree's root. Regenerating the tree (pnpm generate:eligibility-tree) and redeploying
// rotates the one valid root for both sides at once.

import { randomUUID } from "node:crypto"
import { createError, defineEventHandler, readBody, setHeader } from "h3"
import { toHex, type Hex } from "viem"
import {
  ELIGIBLE_ADDRESS_CATEGORY_ID,
  type EligibleAddressCategoryId,
} from "../lib/eligibility/constants"
import { eligibilityPublicInputs } from "../lib/eligibility/prover/public-inputs"
import { verifyEligibilityProof } from "../lib/eligibility/prover/prove"
import type { EligibleAddressTreeJson } from "../lib/eligibility/tree"
import treeJson from "../lib/eligibility/data/eligible-addresses-tree.json"
import { useAuth } from "./auth"
import type { Db } from "./db"

export const ELIGIBILITY_TREE = treeJson as EligibleAddressTreeJson

/** The only Merkle root a submitted proof is accepted against. */
export const ELIGIBILITY_ROOT: Hex = toHex(BigInt(ELIGIBILITY_TREE.root), { size: 32 })

const CATEGORIES: number[] = Object.values(ELIGIBLE_ADDRESS_CATEGORY_ID)

export function useDb(event: { context: Record<string, unknown> }): Db {
  const db = event.context.db as Db | undefined
  if (!db) throw createError({ statusCode: 500, statusMessage: "db not initialized" })
  return db
}

async function requireUserId(event: Parameters<typeof useAuth>[0]): Promise<string> {
  const session = await useAuth(event).api.getSession({ headers: event.headers })
  if (!session) throw createError({ statusCode: 401, statusMessage: "Unauthorized" })
  return session.user.id
}

/** True when inserted; false when this (category, nullifier) was already claimed. */
async function insertClaim(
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

// Per-category boolean flag on the user row, set when a verified proof awards the category.
const USER_FLAG_COLUMN: Record<EligibleAddressCategoryId, string> = {
  [ELIGIBLE_ADDRESS_CATEGORY_ID.ZKMONEY_USER]: "past_zkmoney_user",
  [ELIGIBLE_ADDRESS_CATEGORY_ID.AZTEC_TOKEN_SALE_PARTICIPANT]: "aztec_token_sale_participant",
}

async function setUserCategoryFlag(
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

async function claimedCategories(db: Db, userId: string): Promise<number[]> {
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

/** The full tree, downloaded by the client for local (address-never-leaves-the-browser) checks. */
export const eligibilityTreeGet = defineEventHandler((event) => {
  // Fresh-ish clients matter more than cache hits: a rotated root strands stale trees.
  setHeader(event, "Cache-Control", "public, max-age=300")
  return ELIGIBILITY_TREE
})

/** Categories the signed-in user has already claimed (cross-device verified state). */
export const eligibilityClaimsGet = defineEventHandler(async (event) => {
  const userId = await requireUserId(event)
  return { categories: await claimedCategories(useDb(event), userId) }
})

/**
 * Records a client-side eligibility proof. The browser sends only the proof, the Merkle root, the
 * nullifier, and the claimed category, never the ETH address. The proof is verified against the
 * server's own root, then the (category, nullifier) pair is burned; a repeat claim of the same
 * pair verifies but awards nothing.
 */
export const eligibilityClaimPost = defineEventHandler(async (event) => {
  const userId = await requireUserId(event)
  const body = (await readBody(event)) as {
    proof?: unknown
    merkleRoot?: unknown
    nullifier?: unknown
    category?: unknown
  } | null

  const proof = typeof body?.proof === "string" ? body.proof : ""
  const merkleRoot = typeof body?.merkleRoot === "string" ? body.merkleRoot : ""
  const nullifier = typeof body?.nullifier === "string" ? body.nullifier : ""
  const category = body?.category
  const isHex = (v: string) => /^0x[0-9a-fA-F]+$/.test(v)
  if (
    !isHex(proof) ||
    !isHex(merkleRoot) ||
    !isHex(nullifier) ||
    typeof category !== "number" ||
    !CATEGORIES.includes(category)
  ) {
    throw createError({
      statusCode: 400,
      statusMessage: "Expected proof, merkleRoot, nullifier (hex) and category (1 or 2)",
    })
  }

  // Trust anchor: never verify against a client-supplied root.
  if (BigInt(merkleRoot) !== BigInt(ELIGIBILITY_ROOT)) {
    throw createError({
      statusCode: 400,
      statusMessage: "Merkle root does not match the current eligibility list",
    })
  }

  // Canonical 32-byte form so the dedupe key is unique per field value.
  const canonicalNullifier = toHex(BigInt(nullifier), { size: 32 })
  const publicInputs = eligibilityPublicInputs({
    merkleRoot: ELIGIBILITY_ROOT,
    category,
    nullifier: canonicalNullifier,
  })
  // bb.js throws on malformed proof bytes (vs returning false on a sound-but-wrong proof); both
  // are the client's fault, never a server error.
  const valid = await verifyEligibilityProof(proof as Hex, publicInputs).catch(() => false)
  if (!valid) {
    throw createError({ statusCode: 400, statusMessage: "Invalid proof" })
  }

  const db = useDb(event)
  const awarded = await insertClaim(db, {
    userId,
    category,
    nullifier: canonicalNullifier,
    merkleRoot: ELIGIBILITY_ROOT,
    proof,
  })
  if (awarded) {
    await setUserCategoryFlag(db, userId, category as EligibleAddressCategoryId)
  }
  return {
    verified: true,
    awarded,
    category: category as EligibleAddressCategoryId,
  }
})
