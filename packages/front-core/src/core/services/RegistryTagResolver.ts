/**
 * Forward tag resolution against the oxide registries — the replacement for the
 * legacy ens-gateway `/resolve-l2`. Normalizes + validates the bare tag,
 * composes the wire nameHash, and reads the recipient's metadata record through
 * the sdk primitive. front-core owns the tag→nameHash composition and the result
 * shaping; the contract reads originate in sdk (`readUserByNameHash`, which pairs
 * the NameRegistry's owner lookup with the AccountMetadataRegistry's record).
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
import { readUserByNameHash, readXmtpBinding } from "@obsidion/sdk"
import { normalizeTag } from "../../utils/normalizeTag"
import { composeWireNameHash } from "./wireDomain"

export interface RegistryTagResolverConfig {
  /** viem read client for the registries' chain (passed opaquely to the sdk read). */
  client: PublicClient
  /** NameRegistry — resolves `nameHash → account`. */
  registry: Address
  /** AccountMetadataRegistry — holds the account's l2Address, stealth key and rollup version. */
  accountMetadataRegistry: Address
  /** Wire domain (`tuple.ensDomain`): `oxidestaging.eth` on testnet, `zk.money` on mainnet. */
  ensDomain: string
  /** L1 chain id the registries + accounts live on — scopes the XMTP binding signature. */
  chainId: number
}

export type RegistryTagResolution =
  | {
      status: "resolved"
      l2Address: string
      rollupId: string
      /** secp256k1 SIPA deposit key (K1Point x‖y) — NOT the Aztec tagging key. */
      sipaStealthPublicKey: { x: bigint; y: bigint }
      /**
       * The recipient's verified XMTP address from their OxideAccount KV binding,
       * or null when unpublished / unverifiable / unreachable. Feeds the
       * transfer-DM broadcaster; a null just skips the notification (the on-chain
       * event still delivers the transfer).
       */
      xmtpAddress: string | null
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
    if (normalized === null) throw new TagValidationError(`Invalid tag: ${tag}`)

    const nameHash = composeWireNameHash(normalized, this.config.ensDomain)
    const record = await readUserByNameHash(
      this.config.client,
      this.config.registry,
      this.config.accountMetadataRegistry,
      nameHash,
    )
    if (record === null) return { status: "notFound" }
    if (record.rollupVersion !== currentRollupVersion) return { status: "staleRollup" }

    // Best-effort forward XMTP target. A resolvable tag must stay resolvable even
    // when the binding is absent, unverifiable, or its KV read throws — a
    // transport failure here degrades to a null address, never a resolution
    // failure. Scoped to this read so a throw cannot mask notFound/staleRollup.
    let xmtpAddress: string | null = null
    try {
      const binding = await readXmtpBinding(this.config.client, record.account, this.config.chainId)
      xmtpAddress = binding?.xmtpAddress ?? null
    } catch {
      xmtpAddress = null
    }

    return {
      status: "resolved",
      l2Address: record.l2Address,
      rollupId: record.rollupVersion.toString(),
      sipaStealthPublicKey: record.sipaStealthPublicKey,
      xmtpAddress,
    }
  }
}
