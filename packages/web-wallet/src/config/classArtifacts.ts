import {
  createClassArtifactResolver,
  getSipaBroadcasterArtifact,
  resolveInstanceArtifact,
  type ObsidionWallet,
} from "@obsidion/sdk"
import { AztecAddress } from "@aztec/stdlib/aztec-address"

export type WebClassArtifactResolver = ReturnType<typeof createClassArtifactResolver>

let resolveWebClassArtifact: WebClassArtifactResolver | undefined

export function setWebClassArtifactResolver(resolve: WebClassArtifactResolver | undefined): void {
  resolveWebClassArtifact = resolve
}

export function getWebSipaBroadcasterArtifact(
  wallet: ObsidionWallet,
  address: string | AztecAddress,
) {
  if (!resolveWebClassArtifact) return getSipaBroadcasterArtifact()
  return resolveInstanceArtifact(
    wallet.node,
    typeof address === "string" ? AztecAddress.fromStringUnsafe(address) : address,
    getSipaBroadcasterArtifact,
    resolveWebClassArtifact,
  )
}
