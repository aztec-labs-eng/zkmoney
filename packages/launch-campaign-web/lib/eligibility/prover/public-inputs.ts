// Reconstructs the circuit's public-input vector. UltraHonk verification needs the full ordered
// public inputs; rather than trust a client-supplied vector, the server rebuilds it from values it
// controls (its own Merkle root and the claimed category) plus the submitted nullifier, which the
// proof binds. ABI order: merkle_root, category, nullifier (the return value).

import { toHex, type Hex } from "viem"

export interface ProofPublicInputs {
  merkleRoot: Hex
  /** Numeric category id (1 = past zk.money user, 2 = Aztec token sale participant). */
  category: number
  nullifier: Hex
}

const field = (value: bigint | number | Hex): string => toHex(BigInt(value), { size: 32 })

export function eligibilityPublicInputs({
  merkleRoot,
  category,
  nullifier,
}: ProofPublicInputs): string[] {
  return [field(merkleRoot), field(category), field(nullifier)]
}
