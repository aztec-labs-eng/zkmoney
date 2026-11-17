import { concatHex, keccak256, toBytes, toHex, type Hex } from "viem"
import type { Fr } from "@aztec-labs/aztec.js/fields"
import { L2_BINDING_MESSAGE_PREFIX } from "@obsidion/core/constants"
import type { NameClaimResponse, OxideEnvTuple } from "@obsidion/core/types"
import {
  bootstrapKeyProof,
  type NameClaimWitness,
  type ObsidionAccount,
  type OxideAccountBinding,
  type RegistrationWitness,
} from "@obsidion/sdk"
import { composeWireNameHash } from "../core/services/wireDomain"
import { deriveBootstrapKey, deriveBootstrapScalar } from "./oxideAccountKeys"
import { requireTupleField } from "./oxideTupleField"

/** Shared web/mobile NameClaim and attestation binding to the destination L2 account. */
export async function metadataMigrationBinding(
  secretKey: Fr,
  recipient: Hex,
  nameHash: Hex,
): Promise<OxideAccountBinding> {
  const bootstrap = deriveBootstrapKey(secretKey)
  const publicKey = toBytes(bootstrap.publicKey)
  const signature = await bootstrap.sign({
    hash: keccak256(
      concatHex([toHex(new TextEncoder().encode(L2_BINDING_MESSAGE_PREFIX)), recipient]),
    ),
  })
  return {
    nameHash: toBytes(nameHash),
    bootstrapPubKeyX: publicKey.slice(1, 33),
    bootstrapPubKeyY: publicKey.slice(33, 65),
    bindingSig: toBytes(signature).slice(0, 64),
  }
}

/** The registration gate's key witnesses for this wallet's bootstrap key and the name it holds. */
export function registrationKeyProof(
  secretKey: Fr,
  nameHash: Hex,
): Omit<RegistrationWitness, "leafIndex"> {
  return { nameHash: toBytes(nameHash), ...bootstrapKeyProof(deriveBootstrapScalar(secretKey)) }
}

/**
 * The NameClaim gate's eligibility witness: the binding to this L2 account plus the REAL NameClaim
 * the domain owner signed.
 *
 * `nameHash` is what the signature actually covers, so a recovered claim passes the value from the
 * Registry's `NameClaimed` log rather than recomposing it — recovery then needs no plaintext tag,
 * and a stale `handle` can't silently produce a node the signature doesn't match.
 */
export async function buildClaimSubscribeWitness(
  handle: string,
  keys: { account: Pick<ObsidionAccount, "getAddress">; secretKey: Fr },
  claim: Pick<NameClaimResponse, "signature" | "nonce" | "deadline">,
  tuple: OxideEnvTuple,
  nameHash?: Hex,
): Promise<NameClaimWitness> {
  const ensDomain = requireTupleField(tuple, "ensDomain")
  const node = nameHash ?? composeWireNameHash(handle, ensDomain)
  const recipient = keys.account.getAddress().toString() as Hex
  return {
    ...(await metadataMigrationBinding(keys.secretKey, recipient, node)),
    nonce: toBytes(toHex(BigInt(claim.nonce), { size: 32 })),
    deadline: toBytes(toHex(BigInt(claim.deadline), { size: 32 })),
    claimSig: toBytes(claim.signature).slice(0, 64),
  }
}
