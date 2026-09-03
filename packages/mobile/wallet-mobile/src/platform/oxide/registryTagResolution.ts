/**
 * Binds the app's L1 config (chain, RPC, resolved manifest) to front-core's shared Registry tag
 * resolution, so every recipient-side call site (send / add-contact / QR / incoming-transfer)
 * shares one construction path.
 */

import { type PublicClient, createPublicClient, http } from "viem"
import {
  resolveTagViaRegistry as resolveViaFrontCore,
  isTagRegisteredOnRegistry as isRegisteredViaFrontCore,
  type RegistryTagResolution,
} from "@obsidion/front-core"

import { getOxideEnvProfile, L1_RPC_URL, NETWORK } from "../../config"
import { TARGET_CHAIN } from "../../wallet/config"

function resolutionOpts() {
  const oxide = getOxideEnvProfile()
  return {
    publicClient: createPublicClient({
      chain: TARGET_CHAIN,
      transport: http(L1_RPC_URL),
    }) as PublicClient,
    manifestUrl: oxide.manifestUrl,
    version: oxide.version,
    portal: oxide.portal,
    network: NETWORK,
    chainId: TARGET_CHAIN.id,
    expectedGitSha: oxide.expectedGitSha,
  }
}

export function resolveTagViaRegistry(tag: string): Promise<RegistryTagResolution> {
  return resolveViaFrontCore(tag, resolutionOpts())
}

export function isTagRegisteredOnRegistry(tag: string): Promise<boolean> {
  return isRegisteredViaFrontCore(tag, resolutionOpts())
}
