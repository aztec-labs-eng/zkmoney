import {
  type createClassArtifactResolver,
  getBroadcasterArtifact,
  resolveInstanceArtifact,
  type ObsidionWallet,
} from "@obsidion/sdk"
import { AztecAddress } from "@aztec-labs/stdlib/aztec-address"

export type WebClassArtifactResolver = ReturnType<typeof createClassArtifactResolver>

/**
 * The broadcaster artifact of the instance at an address, through the profile's class catalog
 * `resolve`. `instance`: the broadcaster's on-chain instance when the caller already read it.
 */
export const webBroadcasterArtifact =
  (resolve: WebClassArtifactResolver | undefined) =>
  (
    wallet: ObsidionWallet,
    address: string | AztecAddress,
    instance?: { currentContractClassId: { toString(): string } },
  ) =>
    resolveInstanceArtifact(
      instance ? { getContract: async () => instance } : wallet.node,
      typeof address === "string" ? AztecAddress.fromStringUnsafe(address) : address,
      getBroadcasterArtifact,
      resolve,
    )
