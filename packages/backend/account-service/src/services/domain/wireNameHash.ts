import { namehash } from "viem/ens"
import type { Hex } from "viem"

import type { IdentityHasher } from "../../stores/identityHash.js"

/**
 * The oxide Registry wire-domain node for a bare tag — the backend copy of front-core's
 * `composeWireNameHash` (backend cannot import front-core). Raw `namehash`, no ENS normalize, to
 * stay byte-identical with the client and the oxide `register_name` reference flow. A pinned
 * vector in wireNameHash.test.ts and front-core's wireDomain.test.ts keeps the two copies (and the
 * two viem builds) from drifting.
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
 * The stored form of a session's name binding: a peppered digest of the handle's wire nameHash.
 * Peppered because handles are an enumerable space — a raw namehash over a known domain is
 * dictionary-reversible, no better than the plaintext handle. Hex parsing is case-insensitive, so
 * both sides of the /domain/sign comparison normalize for free.
 */
export function boundNameDigest(hasher: IdentityHasher, nameHash: string): Buffer {
  return hasher.hash("x-session:bound-name", Buffer.from(nameHash.slice(2), "hex"))
}
