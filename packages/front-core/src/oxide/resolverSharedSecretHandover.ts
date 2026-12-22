/**
 * The handover a write of the account's record posts when it sets the record's operator: the
 * account's resolver shared secret, sealed to that operator's MLKEM1024-P384 key in the browser.
 * internal-docs/oxide-periphery/resolver-shared-secret.md defines it.
 */
import { type Address, type Hex, type PublicClient, hexToBytes, sha256 } from "viem"
import type { SipaResolverOperatorRecord } from "@obsidion/sdk"
import { readResolverOperator } from "@obsidion/l1-contracts/account_metadata_registry.js"
import {
  sealResolverSharedSecret,
  type ResolverSharedSecretContext,
} from "@obsidion/l1-contracts/resolver_shared_secret.js"
import { WalletError } from "../engine/errors"
import { deriveResolverSharedSecret, type FieldLike } from "./oxideAccountKeys"

/** Seals the account's resolver shared secret for `context.operator`, bound to `context`. */
export type ResolverSharedSecretSealer = (
  masterSecret: FieldLike,
  context: ResolverSharedSecretContext,
) => Promise<Hex>

/**
 * A sealer that takes the operator's public key from `operatorRecords`, and seals once the key's
 * SHA-256 matches the operator's entry read at seal time. Each seal draws fresh randomness.
 */
export function createResolverSharedSecretSealer(deps: {
  publicClient: PublicClient
  /**
   * The operator records `registry` holds, each with its public key: the page's operator-records
   * Query, or a read of it the caller holds.
   */
  operatorRecords(registry: Address): Promise<readonly SipaResolverOperatorRecord[]>
}): ResolverSharedSecretSealer {
  return async (masterSecret, context) => {
    const [records, entry] = await Promise.all([
      deps.operatorRecords(context.registry),
      readResolverOperator(deps.publicClient, context.registry, context.operator),
    ])
    const operator = context.operator.toLowerCase()
    const record = records.find((r) => r.owner.toLowerCase() === operator)
    if (!record) throw new WalletError("unknown", `${context.operator} has no public key`)
    if (sha256(record.publicKey).toLowerCase() !== entry.publicKeyHash.toLowerCase())
      throw new WalletError("unknown", `${context.operator} holds another public key`)
    return sealResolverSharedSecret(
      hexToBytes(record.publicKey),
      deriveResolverSharedSecret(masterSecret, context.operator),
      context,
    )
  }
}
