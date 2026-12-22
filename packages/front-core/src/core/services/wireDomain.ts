import { namehash } from "viem/ens"
import type { Hex } from "viem"
import { WalletError } from "../../engine/errors"

export function composeWireNameHash(bareTag: string, ensDomain: string): Hex {
  return wireNode(bareTag.trim().toLowerCase(), ensDomain)
}

function wireNode(tag: string, ensDomain: string): Hex {
  const domain = ensDomain.trim()
  if (!tag) throw new WalletError("invariant", "composeWireNameHash: empty tag")
  if (!domain) throw new WalletError("invariant", "composeWireNameHash: empty ensDomain")
  const suffix = `.${domain}`
  const fqdn = tag.endsWith(suffix) ? tag : `${tag}${suffix}`
  return namehash(fqdn)
}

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

function stripSuffixFold(value: string, suffix: string): string {
  return value.toLowerCase().endsWith(suffix.toLowerCase())
    ? value.slice(0, value.length - suffix.length)
    : value
}
