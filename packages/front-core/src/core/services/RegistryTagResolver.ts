/**
 * Forward tag resolution against the oxide Registry — the replacement for the
 * legacy ens-gateway `/resolve-l2`. Normalizes + validates the bare tag,
 * composes the wire nameHash, and reads the recipient's Registry User record
 * through the sdk primitive. front-core owns the tag→nameHash composition and
 * the result shaping; the contract read itself originates in sdk
 * (`readUserByNameHash`).
 *
 * The discriminated result preserves the two load-bearing semantics of the
 * legacy resolver:
 *   - Rollup scoping — a record on a different `rollupVersion` points at a
 *     dead-rollup address, so a mismatch surfaces as `staleRollup` (the legacy
 *     server-side 404), never a live `resolved`.
 *   - Transport vs absence — a confirmed zero-address read is `notFound`
 *     (permanent); an RPC/transport failure throws (retryable). Callers
 *     narrowing to the `ITagForwardResolver` `{ l2Address } | null` contract
 *     collapse both `notFound` and `staleRollup` to null.
 */

import type { Address, PublicClient } from "viem"
import { readUserByNameHash } from "@obsidion/sdk"
import { normalizeTag, validateTag } from "../../utils/normalizeTag"
import { composeWireNameHash } from "./wireDomain"

export interface RegistryTagResolverConfig {
  /** viem read client for the Registry's chain (passed opaquely to the sdk read). */
  client: PublicClient
  registry: Address
  /** Wire domain (manifest `tuple.ensDomain`, dev `oxidestaging.eth`) — NOT `zk.money`. */
  ensDomain: string
}

export type RegistryTagResolution =
  | {
      status: "resolved"
      l2Address: string
      rollupId: string
      /** secp256k1 SIPA deposit key (K1Point x‖y) — NOT the Aztec tagging key. */
      sipaStealthPublicKey: { x: bigint; y: bigint }
      /** Always null — the legacy XMTP address field has no on-chain source. */
      xmtpAddress: null
    }
  | { status: "notFound" }
  | { status: "staleRollup" }

/**
 * Thrown for invalid / non-ASCII tags, rejected before any nameHash or RPC. A
 * validation throw is a permanent rejection, distinct from a transport throw —
 * callers that map throws to deferred-retry must catch this separately.
 */
export class TagValidationError extends Error {
  constructor(message: string) {
    super(message)
    this.name = "TagValidationError"
  }
}

export class RegistryTagResolver {
  constructor(private readonly config: RegistryTagResolverConfig) {}

  async resolveTag(tag: string, currentRollupVersion: bigint): Promise<RegistryTagResolution> {
    const normalized = normalizeTag(tag)
    const validation = validateTag(normalized)
    if (!validation.valid) {
      throw new TagValidationError(validation.error ?? `Invalid tag: ${tag}`)
    }

    const nameHash = composeWireNameHash(normalized, this.config.ensDomain)
    const record = await readUserByNameHash(this.config.client, this.config.registry, nameHash)
    if (record === null) return { status: "notFound" }
    if (record.rollupVersion !== currentRollupVersion) return { status: "staleRollup" }

    return {
      status: "resolved",
      l2Address: record.l2Address,
      rollupId: record.rollupVersion.toString(),
      sipaStealthPublicKey: record.sipaStealthPublicKey,
      xmtpAddress: null,
    }
  }
}
