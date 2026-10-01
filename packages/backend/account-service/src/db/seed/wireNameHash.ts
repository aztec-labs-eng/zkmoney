import { namehash } from "viem/ens"
import type { Hex } from "viem"

/**
 * The oxide Registry node for a bare tag: `namehash(<tag>.<ensDomain>)`, raw namehash with no ENS
 * normalize. Mirrors front-core's `composeWireNameHash` (`core/services/wireDomain.ts`), which the
 * service cannot import; `test/blocklistSeed.pg.test.ts` pins both to the same vector.
 */
export function composeWireNameHash(bareTag: string, ensDomain: string): Hex {
  const tag = bareTag.trim().toLowerCase()
  const domain = ensDomain.trim()
  if (!tag) throw new Error("composeWireNameHash: empty tag")
  if (!domain) throw new Error("composeWireNameHash: empty ensDomain")
  const suffix = `.${domain}`
  return namehash(tag.endsWith(suffix) ? tag : `${tag}${suffix}`)
}
