/**
 * Binds the app's L1 config (chain, RPC, pinned manifest) to front-core's shared Registry tag
 * resolution, so every recipient-side call site (send / add-contact / QR / incoming-transfer)
 * shares one construction path.
 */

import { type PublicClient, createPublicClient, http } from "viem"
import {
  resolveTagViaRegistry as resolveViaFrontCore,
  isTagRegisteredOnRegistry as isRegisteredViaFrontCore,
  type RegistryTagResolution,
} from "@obsidion/front-core"

import { L1_RPC_URL, NETWORK, OXIDE_ENV_OVERRIDE } from "../../config"
import { TARGET_CHAIN } from "../../wallet/config"

function resolutionOpts() {
  if (!OXIDE_ENV_OVERRIDE) {
    throw new Error("forward tag resolution requires the dev oxide env (EXPO_PUBLIC_OXIDE_ENV=dev)")
  }
  return {
    publicClient: createPublicClient({
      chain: TARGET_CHAIN,
      transport: http(L1_RPC_URL),
    }) as PublicClient,
    manifestUrl: OXIDE_ENV_OVERRIDE.manifestUrl,
    version: OXIDE_ENV_OVERRIDE.version,
    network: NETWORK,
    chainId: TARGET_CHAIN.id,
    expectedGitSha: OXIDE_ENV_OVERRIDE.expectedGitSha,
  }
}

export function resolveTagViaRegistry(tag: string): Promise<RegistryTagResolution> {
  return resolveViaFrontCore(tag, resolutionOpts())
}

export function isTagRegisteredOnRegistry(tag: string): Promise<boolean> {
  return isRegisteredViaFrontCore(tag, resolutionOpts())
}
