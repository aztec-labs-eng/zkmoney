import type { Address, PublicClient } from "viem"
import { readUserByNameHash, readUserL2AddressAt } from "@obsidion/sdk"
import { WalletError } from "../../engine/errors"
import { normalizeTag } from "../../utils/normalizeTag"
import { composeWireNameHash } from "./wireDomain"

export interface RegistryTagResolverConfig {
  client: PublicClient
  registry: Address
  accountMetadataRegistry: Address
  ensDomain: string
}

export type RegistryTagResolution =
  | {
      status: "resolved"
      account: string
      l2Address: string
      rollupId: string
      sipaStealthPublicKey: { x: bigint; y: bigint }
      xmtpAddress: string
    }
  | { status: "notFound" }
  | { status: "staleRollup" }

export class RegistryTagResolver {
  constructor(private readonly config: RegistryTagResolverConfig) {}

  async resolveTag(
    tag: string,
    currentRollupVersion: bigint,
    retiredRollupVersions?: () => Promise<readonly string[]>,
  ): Promise<RegistryTagResolution> {
    const normalized = normalizeTag(tag)
    if (normalized === null) throw new WalletError("name.invalid", `Invalid tag: ${tag}`)

    const nameHash = composeWireNameHash(normalized, this.config.ensDomain)
    const record = await readUserByNameHash(
      this.config.client,
      this.config.registry,
      this.config.accountMetadataRegistry,
      nameHash,
    )
    if (record === null) return { status: "notFound" }
    if (
      record.rollupVersion !== currentRollupVersion &&
      !(await retiredRollupVersions?.())?.includes(record.rollupVersion.toString())
    ) {
      return { status: "staleRollup" }
    }

    return {
      status: "resolved",
      account: record.account,
      l2Address: record.l2Address,
      rollupId: record.rollupVersion.toString(),
      sipaStealthPublicKey: record.sipaStealthPublicKey,
      xmtpAddress: record.bootstrapOwner,
    }
  }

  async resolveTagAt(
    tag: string,
    rollupVersion: bigint,
    blockNumber: bigint,
  ): Promise<string | null> {
    const normalized = normalizeTag(tag)
    if (normalized === null) return null
    return readUserL2AddressAt(
      this.config.client,
      this.config.registry,
      this.config.accountMetadataRegistry,
      composeWireNameHash(normalized, this.config.ensDomain),
      rollupVersion,
      blockNumber,
    )
  }
}
