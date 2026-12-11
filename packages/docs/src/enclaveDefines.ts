import { fileURLToPath } from "node:url"
import { resolveTarget } from "@obsidion/deployctl/target"
import type { EnclaveSources } from "./enclaveImages"

const REPO_ROOT = fileURLToPath(new URL("../../..", import.meta.url))

/**
 * The constants the enclave-images table reads (src/enclaveImages.ts), for a build of `network`.
 * Each network's profile URL is the one its wallet loads: deployctl resolves the prod and staging
 * targets, and the wallet build exports their `configProfileUrl` as `VITE_CONFIG_PROFILE_URL`. Its
 * generation follows the checked-out Aztec version, so the table reads the generation of the
 * commit the docs build from, as a wallet deploy from that commit does.
 */
export function enclaveDefines(network: EnclaveSources["network"]): Record<string, string> {
  return {
    __ENCLAVE_NETWORK__: JSON.stringify(network),
    __ENCLAVE_PROFILE_URLS__: JSON.stringify({
      mainnet: resolveTarget(REPO_ROOT, "prod").configProfileUrl,
      testnet: resolveTarget(REPO_ROOT, "staging").configProfileUrl,
    }),
  }
}
