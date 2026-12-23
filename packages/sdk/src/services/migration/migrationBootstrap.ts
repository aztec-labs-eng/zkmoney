import { Fr } from "@aztec-labs/aztec.js/fields"
import type { AztecAddress } from "@aztec-labs/aztec.js/addresses"
import type { AztecNode } from "@aztec-labs/aztec.js/node"
import { poseidon2HashWithSeparator } from "@aztec-labs/foundation/crypto/poseidon"
import { siloNullifier } from "@aztec-labs/stdlib/hash"
import type { BlockParameter } from "@aztec-labs/stdlib/block"
import { MerkleTreeId } from "@aztec-labs/stdlib/trees"

/**
 * Whether a bootstrap key subscribed on a rail its key gates as of `block`, whichever flow or
 * device sent it: the registration and migration gates share the identity. It is bootstrap_key.nr's
 * `bootstrap_key_identity`, over the key witness's two 16-byte halves, and `subscribe` spends one
 * nullifier per identity and rail.
 */
export async function claimFpcRegistrationSubscribed(
  node: Pick<AztecNode, "findLeavesIndexes">,
  fpc: AztecAddress,
  keyWitness: Uint8Array,
  railId: number,
  block: BlockParameter = "latest",
): Promise<boolean> {
  const half = (bytes: Uint8Array) => new Fr(BigInt(`0x${Buffer.from(bytes).toString("hex")}`))
  const identity = await poseidon2HashWithSeparator(
    [half(keyWitness.subarray(0, 16)), half(keyWitness.subarray(16, 32))],
    1241,
  )
  const inner = await poseidon2HashWithSeparator([identity, new Fr(railId)], 1236)
  const [leaf] = await node.findLeavesIndexes(block, MerkleTreeId.NULLIFIER_TREE, [
    await siloNullifier(fpc, inner),
  ])
  return leaf !== undefined
}
