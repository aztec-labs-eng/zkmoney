import { concatHex, keccak256, toBytes, toHex, type Hex } from "viem"
import type { Fr } from "@aztec-labs/aztec.js/fields"
import { L2_BINDING_MESSAGE_PREFIX } from "@obsidion/core/constants"
import {
  bootstrapKeyProof,
  type OxideAccountBinding,
  type RegistrationWitness,
} from "@obsidion/sdk"
import { deriveBootstrapKey, deriveBootstrapScalar } from "./oxideAccountKeys"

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

export function registrationKeyProof(
  secretKey: Fr,
  nameHash: Hex,
): Omit<RegistrationWitness, "leafIndex"> {
  return { nameHash: toBytes(nameHash), ...bootstrapKeyProof(deriveBootstrapScalar(secretKey)) }
}
