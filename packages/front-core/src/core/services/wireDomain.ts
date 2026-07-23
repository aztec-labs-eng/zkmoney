import { namehash } from "viem/ens"
import type { Hex } from "viem"

/**
 * Compose the oxide Registry wire-domain node from a BARE wallet tag.
 *
 * Tags are stored bare (`"alice"`); the `@alice.zk.money` form is display chrome
 * only. The Registry registration/resolution node is built here from the bare tag
 * plus the supplied wire domain (`tuple.ensDomain`): `oxidestaging.eth` on testnet,
 * `zk.money` on mainnet (app-overlaid there, since prod.json leaves it empty). Raw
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
