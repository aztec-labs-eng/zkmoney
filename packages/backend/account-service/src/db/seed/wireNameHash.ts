import { namehash } from "viem/ens"
import type { Hex } from "viem"

export function composeWireNameHash(bareTag: string, ensDomain: string): Hex {
  const tag = bareTag.trim().toLowerCase()
  const domain = ensDomain.trim()
  if (!tag) throw new Error("composeWireNameHash: empty tag")
  if (!domain) throw new Error("composeWireNameHash: empty ensDomain")
  const suffix = `.${domain}`
  return namehash(tag.endsWith(suffix) ? tag : `${tag}${suffix}`)
}
