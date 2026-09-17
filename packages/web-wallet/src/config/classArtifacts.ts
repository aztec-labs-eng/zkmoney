import {
  createClassArtifactResolver,
  getSipaBroadcasterArtifact,
  resolveInstanceArtifact,
  type ObsidionWallet,
} from "@obsidion/sdk"
import { AztecAddress } from "@aztec/stdlib/aztec-address"

const catalog = import.meta.env.VITE_CLASS_ARTIFACT_CATALOG
export const resolveWebClassArtifact = catalog
  ? createClassArtifactResolver(JSON.parse(catalog))
  : undefined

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
