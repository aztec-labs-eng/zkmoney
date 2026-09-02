import { namehash } from "viem/ens"
import type { Hex } from "viem"

/**
 * Compose the oxide Registry wire-domain node from a BARE wallet tag.
 *
 * Tags are stored bare (`"alice"`); the `@alice.zk.money` form is display chrome
 * only. The Registry registration/resolution node is built here from the bare tag
 * plus the supplied wire domain (`tuple.ensDomain`): `oxidestaging.eth` on testnet,
 * `zk.money` on mainnet (app-overlaid there, since the prod.v4.json entry leaves it empty). Raw
 * `namehash` (no ENS normalize) to stay byte-identical with the oxide
 * `register_name` reference flow.
 */
export function composeWireNameHash(bareTag: string, ensDomain: string): Hex {
  const tag = bareTag.trim()
  const domain = ensDomain.trim()
  if (!tag) throw new Error("composeWireNameHash: empty tag")
  if (!domain) throw new Error("composeWireNameHash: empty ensDomain")
  const suffix = `.${domain}`
  const fqdn = tag.endsWith(suffix) ? tag : `${tag}${suffix}`
  return namehash(fqdn)
}

/**
 * Match a candidate tag against a registered wire node. Structural decoration is canonicalized
 * away — whitespace, a leading `@`, a `.${ensDomain}` or display `.zk.money` suffix — but casing
 * is not: registration hashes the tag as typed, so the case-preserved bare form is tried first
 * and its lowercase form second. Returns the bare form that hashed, so callers persist a tag
 * that keeps matching; null when neither form does.
 */
export function matchWireNameHash(
  candidate: string | null | undefined,
  ensDomain: string,
  nameHash: Hex,
): string | null {
  if (!candidate) return null
  let bare = candidate.trim()
  if (bare.startsWith("@")) bare = bare.slice(1)
  bare = stripSuffixFold(bare, `.${ensDomain.trim()}`)
  bare = stripSuffixFold(bare, ".zk.money")
  bare = bare.trim()
  if (!bare) return null
  const needle = nameHash.toLowerCase()
  if (composeWireNameHash(bare, ensDomain).toLowerCase() === needle) return bare
  const lower = bare.toLowerCase()
  if (lower !== bare && composeWireNameHash(lower, ensDomain).toLowerCase() === needle) return lower
  return null
}

function stripSuffixFold(value: string, suffix: string): string {
  return value.toLowerCase().endsWith(suffix.toLowerCase())
    ? value.slice(0, value.length - suffix.length)
    : value
}
