/** What the ClaimFPC gates' witnesses need from the wallet's keys. */
import { toBytes, toHex, type Hex } from "viem"
import { composeWireNameHash, metadataMigrationBinding } from "@obsidion/front-core"
import type { NameClaimResponse } from "@obsidion/core/types"
import type { NameClaimWitness, OxideAccountBinding } from "@obsidion/sdk"
import { requireTupleField } from "../../config/oxideTuple"
import type { PageFacts } from "../../session/pageChain"
import type { OnboardingKeys } from "../../session/account"

function bigintTo32(value: bigint): Uint8Array {
  return toBytes(toHex(value, { size: 32 }))
}

/**
 * What both ClaimFPC gates rest on: the name the L1 side commits to, the bootstrap key that
 * CREATE2-derives the OxideAccount holding it, and that key's signature over this L2 address. The
 * signature never leaves the device, and every part re-derives from the master secret.
 */
export async function buildOxideAccountBinding(
  keys: Pick<OnboardingKeys, "account" | "secretKey">,
  nameHash: Hex,
): Promise<OxideAccountBinding> {
  return metadataMigrationBinding(
    keys.secretKey,
    keys.account.getAddress().toString() as Hex,
    nameHash,
  )
}

/**
 * The NameClaim gate's eligibility witness: the binding above plus the REAL NameClaim the domain
 * owner signed.
 *
 * `nameHash` is what the signature actually covers, so a recovered claim passes the value from the
 * Registry's `NameClaimed` log rather than recomposing it — recovery then needs no plaintext tag,
 * and a stale `handle` can't silently produce a node the signature doesn't match.
 */
export async function buildClaimSubscribeWitness(
  handle: string,
  keys: Pick<OnboardingKeys, "account" | "secretKey">,
  claim: Pick<NameClaimResponse, "signature" | "nonce" | "deadline">,
  { chain }: PageFacts,
  nameHash?: Hex,
): Promise<NameClaimWitness> {
  const tuple = await chain.oxideTuple.read()
  const ensDomain = requireTupleField(tuple, "ensDomain")
  const node = nameHash ?? composeWireNameHash(handle, ensDomain)
  return {
    ...(await buildOxideAccountBinding(keys, node)),
    nonce: bigintTo32(BigInt(claim.nonce)),
    deadline: bigintTo32(BigInt(claim.deadline)),
    claimSig: toBytes(claim.signature).slice(0, 64),
  }
}
