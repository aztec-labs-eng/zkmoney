/**
 * The handover a write of the account's record posts when it sets the record's operator: the
 * account's resolver shared secret, sealed to that operator's MLKEM1024-P384 key in the browser.
 * internal-docs/oxide-periphery/resolver-shared-secret.md defines it.
 */
import { type Hex, type PublicClient, hexToBytes } from "viem"
import type { OxideEnvTuple } from "@obsidion/core/types"
import {
  sealResolverSharedSecret,
  type ResolverSharedSecretContext,
} from "@obsidion/l1-contracts/resolver_shared_secret.js"
import { readOperatorPublicKey } from "@obsidion/l1-contracts/resolver_shared_secret_events.js"
import { deploymentScanRange } from "./deploymentScanRange"
import { deriveResolverSharedSecret, type FieldLike } from "./oxideAccountKeys"

/** Seals the account's resolver shared secret for `context.operator`, bound to `context`. */
export type ResolverSharedSecretSealer = (
  masterSecret: FieldLike,
  context: ResolverSharedSecretContext,
) => Promise<Hex>

/**
 * A sealer over `publicClient`. Each seal reads the operator's public key from its latest
 * `ResolverOperatorUpdated` since `tuple`'s deployment started, once its SHA-256 matches the
 * operator's entry, and draws fresh randomness.
 */
export function createResolverSharedSecretSealer(deps: {
  publicClient: PublicClient
  tuple: Pick<OxideEnvTuple, "deployedAtBlock" | "portal">
}): ResolverSharedSecretSealer {
  return async (masterSecret, context) => {
    const key = await readOperatorPublicKey(
      deps.publicClient,
      context.registry,
      context.operator,
      await deploymentScanRange(deps.publicClient, deps.tuple),
    )
    return sealResolverSharedSecret(
      hexToBytes(key),
      deriveResolverSharedSecret(masterSecret, context.operator),
      context,
    )
  }
}
