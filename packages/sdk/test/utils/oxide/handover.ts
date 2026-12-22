import { RESOLVER_SHARED_SECRET_HANDOVER_BYTES } from "@obsidion/l1-contracts/resolver_shared_secret.js"
import { concatHex, keccak256, slice, toHex, type Hex } from "viem"

/**
 * Stand-ins for an account's shared secret commitment and handover, derived from `tag`. They have the
 * sizes L1 checks, and L1 stores and emits them without reading them, so no key opens the handover.
 */
export function standInHandover(tag: string): { sharedSecretCommitment: Hex; handover: Hex } {
  const words = Array.from(
    { length: Math.ceil(RESOLVER_SHARED_SECRET_HANDOVER_BYTES / 32) },
    (_, i) => keccak256(toHex(`${tag}:handover:${i}`)),
  )
  return {
    sharedSecretCommitment: keccak256(toHex(`${tag}:shared-secret-commitment`)),
    handover: slice(concatHex(words), 0, RESOLVER_SHARED_SECRET_HANDOVER_BYTES),
  }
}
