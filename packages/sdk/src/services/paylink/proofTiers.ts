/**
 * The tier/role vocabulary `PaylinkProofTierRegistry` and the paylink escrows share.
 *
 * A `PaylinkNote` carries a TIER, never a verification key. What a tier admits lives in the
 * registry's public state, one allowlist per ROLE, so rotating a circuit or adding a proof type is
 * a registry write rather than a redeploy. These values mirror the Noir globals in
 * `contracts/libs/paylink_note/src/lib.nr` and `contracts/paylink/paylink_proof_registry`; the two
 * sides are positional, so a value changed here without changing there silently unadmits a circuit.
 *
 * See docs/proposals/paylink-proof-tiers.md.
 */

/** No proof; the link is the credential. `PaylinkDirect` sets a zero registry, never read. */
export const TIER_BEARER = 0n
/** zkJWT identity proof at claim. */
export const TIER_EMAIL = 1n
/** zkEmail invoice proof at deposit, identity proof at claim. */
export const TIER_INVOICE = 2n

/** Who may drain the escrow. Checked by `claim` / `claim_to_l1`. */
export const ROLE_IDENTITY = 0n
/** The invoice the escrow is funded from. Checked by `deposit_with_invoice`. */
export const ROLE_INVOICE = 1n
/** The payout provider's webhook-signing key, admitted by `bridge_key_hash`. */
export const ROLE_PAYOUT = 2n

/** The body's last leaf, which finishes the hash. `paylink_note::ROLE_INVOICE_FINAL`. */
export const ROLE_INVOICE_FINAL = 3n
/** The base64 leaf. `paylink_note::ROLE_INVOICE_B64`. */
export const ROLE_INVOICE_B64 = 4n
/** The attachment lanes: the inflate proof, the page leaves and the objects proof. */
export const ROLE_INVOICE_INFLATE = 5n
export const ROLE_INVOICE_PAGE = 6n
export const ROLE_INVOICE_OBJECTS = 7n
/** The page node, which folds a page's leaves in the browser; a page root is a leaf's or a node's. */
export const ROLE_INVOICE_PAGE_NODE = 8n

/** Proof slots one tier can define — `MAX_ROLES` in the registry contract. */
export const MAX_ROLES = 9
/** Keys admitted per role in one generation — `MAX_VKEYS_PER_ROLE` in the registry contract. */
export const MAX_VKEYS_PER_ROLE = 4

/** One tier's key sets, keyed by role. Roles left out admit nothing. */
export type TierRoleKeys = Partial<Record<number, readonly (string | bigint)[]>>

/**
 * Shape a role→keys map into the padded `(vkey_hashes, counts)` pair `set_tier_vkeys` takes. The
 * call rewrites a tier in full — it bumps the generation first, which orphans every role — so the
 * caller passes every role it wants admitted in one go.
 */
export function tierVkeyArgs(roles: TierRoleKeys): {
  vkeyHashes: bigint[][]
  counts: number[]
} {
  const vkeyHashes: bigint[][] = []
  const counts: number[] = []
  for (let role = 0; role < MAX_ROLES; role++) {
    const keys = (roles[role] ?? []).map((key) => BigInt(key))
    if (keys.length > MAX_VKEYS_PER_ROLE) {
      throw new Error(
        `role ${role} names ${keys.length} vkeys but the registry admits ${MAX_VKEYS_PER_ROLE}`,
      )
    }
    vkeyHashes.push([...keys, ...Array<bigint>(MAX_VKEYS_PER_ROLE - keys.length).fill(0n)])
    counts.push(keys.length)
  }
  return { vkeyHashes, counts }
}
