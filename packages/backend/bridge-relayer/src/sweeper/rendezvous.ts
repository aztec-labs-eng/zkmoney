/**
 * Rendezvous (Highest-Random-Weight) hashing for leaderless sweep assignment.
 *
 * Every instance independently computes the same ranking for a deposit, with no
 * communication: score(member) = keccak256(member ‖ depositAddress), highest
 * score = primary (rank 0). See docs/proposals/decentralized-relayer.md §3.
 *
 * Properties: uniform 1/N distribution (keccak as a random oracle), and
 * removing/adding a member only reshuffles ~1/N of assignments.
 */

import { keccak256, concat, type Address } from "viem"

/** HRW score for a (member, deposit) pair as a bigint. */
export function rendezvousScore(member: Address, depositAddress: Address): bigint {
  return BigInt(keccak256(concat([member, depositAddress])))
}

/**
 * Rank of `self` for `depositAddress` among `members` (0 = primary, highest
 * score). Case-insensitive. Returns `members.length` (lowest priority) if
 * `self` isn't in the set — a misconfiguration that should never make it
 * primary. A set of size ≤ 1 always ranks 0 (single-instance / no peers).
 */
export function rankOf(self: Address, members: Address[], depositAddress: Address): number {
  if (members.length <= 1) return 0
  const selfLower = self.toLowerCase()
  const scored = members.map((m) => ({
    member: m.toLowerCase(),
    score: rendezvousScore(m, depositAddress),
  }))
  // Descending by score; deterministic across instances.
  scored.sort((a, b) => (a.score < b.score ? 1 : a.score > b.score ? -1 : 0))
  const idx = scored.findIndex((s) => s.member === selfLower)
  return idx < 0 ? members.length : idx
}
