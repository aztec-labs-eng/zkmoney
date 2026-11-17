import { namehash } from "viem/ens"
import type { Hex } from "viem"
import { WalletError } from "@obsidion/core/errors"

/**
 * Compose the oxide Registry wire-domain node from a BARE wallet tag.
 *
 * Tags are stored bare (`"alice"`); the `@alice.zk.money` form is display chrome
 * only. The Registry registration/resolution node is built here from the bare tag
 * plus the supplied wire domain (`tuple.ensDomain`): `oxidestaging.eth` on testnet,
 * `zk.money` on mainnet (app-overlaid there, since the prod.v4.json entry leaves it empty). Raw
 * `namehash` (no ENS normalize) to stay byte-identical with the oxide
 * `register_name` reference flow.
 *
 * The tag is case-folded first, so a name registers under the one node every resolver
 * looks it up by. Without that a tag claimed as `Alice` lands on a node no payer reaches.
 */
export function composeWireNameHash(bareTag: string, ensDomain: string): Hex {
  return wireNode(bareTag.trim().toLowerCase(), ensDomain)
}

function wireNode(tag: string, ensDomain: string): Hex {
  const domain = ensDomain.trim()
  if (!tag) throw new Error("composeWireNameHash: empty tag")
  if (!domain) throw new Error("composeWireNameHash: empty ensDomain")
  const suffix = `.${domain}`
  const fqdn = tag.endsWith(suffix) ? tag : `${tag}${suffix}`
  return namehash(fqdn)
}

/**
 * Match a candidate tag against a registered wire node. Structural decoration is canonicalized
 * away — whitespace, a leading `@`, a `.${ensDomain}` or display `.zk.money` suffix — and so is
 * case, because a tag only ever registers folded. Returns the bare folded form, so callers
 * persist a tag that keeps matching; null when it does not hash to the node.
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
  const lower = bare.toLowerCase()
  if (composeWireNameHash(lower, ensDomain).toLowerCase() !== nameHash.toLowerCase()) return null
  return lower
}

/** The bare form of `handle` that hashes to any of `nameHashes`; null when none does. */
export function reservedTagMatch(
  nameHashes: readonly Hex[],
  ensDomain: string,
  handle: string,
): string | null {
  for (const nameHash of nameHashes) {
    const matched = matchWireNameHash(handle, ensDomain, nameHash)
    if (matched) return matched
  }
  return null
}

/** The recovered on-chain claim, pending a plaintext tag to name it. */
export interface EnteredClaim {
  nameHash: string
  address: string
  ensDomain: string
}

/** The bare form of `handle` that hashes to the entered claim's node; null when none does. */
export function tagMatches(entered: EnteredClaim, handle: string): string | null {
  return matchWireNameHash(handle, entered.ensDomain, entered.nameHash as Hex)
}

export function confirmTag(
  entered: EnteredClaim,
  handle: string,
): { handle: string; address: string } {
  const matched = tagMatches(entered, handle)
  if (!matched) throw new WalletError("onboarding.tagMismatch", undefined, { data: { handle } })
  // The matched form is what re-hashes to the claim on every later detection tick.
  return { handle: matched, address: entered.address }
}

function stripSuffixFold(value: string, suffix: string): string {
  return value.toLowerCase().endsWith(suffix.toLowerCase())
    ? value.slice(0, value.length - suffix.length)
    : value
}
