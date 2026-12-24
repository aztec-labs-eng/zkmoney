import { toBytes, type Hex } from "viem"
import type { Fr } from "@aztec-labs/aztec.js/fields"
import { bootstrapKeyProof, type RegistrationWitness } from "@obsidion/sdk"
import { deriveBootstrapScalar } from "./oxideAccountKeys"

/** The registration gate's key witnesses for this wallet's bootstrap key and the name it holds. */
export function registrationKeyProof(
  secretKey: Fr,
  nameHash: Hex,
): Omit<RegistrationWitness, "leafIndex"> {
  return { nameHash: toBytes(nameHash), ...bootstrapKeyProof(deriveBootstrapScalar(secretKey)) }
}
