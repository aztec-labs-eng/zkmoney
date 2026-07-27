import { Network } from "@obsidion/sdk"
import { L1_CHAIN_ID, OXIDE_ENV_PROFILES } from "@obsidion/core/constants"
import type { OxideEnvProfile } from "@obsidion/core/types"

export type WebWalletConfig = {
  network: Network
  nodeUrl: string
  /** address-registry base URL — `/addresses/*` and, on sandbox, `/oxide/sandbox.json`. */
  registryUrl: string
  /** The pointer URL ContractService resolves to the versioned address document. */
  addressRegistryUrl: string
  /**
   * The oxide env-registry profile EVERY consumer must use — ContractService's
   * address overlay, tag resolution, a1 onboarding and the SIPA rail alike.
   * Resolved once here so no call site re-derives a manifest URL.
   */
  oxideProfile: OxideEnvProfile
  /** L1 chain the accounts and the Registry live on. */
  l1ChainId: number
  rpId: string
  rpName: string
  l1RpcUrl: string
  accountServiceUrl: string
  /**
   * Skip the account-service attestation gate. Only valid against an
   * `IS_TEST_MODE=true` instance: the browser has no App Attest, so a client
   * without it cannot satisfy a live gate.
   */
  accountServiceTestMode: boolean
  /**
   * TEE enclave base URL (co-signer for asserted-token operations); `/rpc` is
   * appended. Empty means "use the manifest's own enclaveUrl verbatim".
   */
  enclaveUrl: string
  /** Real WASM proving in the browser (overrides the per-network default). */
  proverEnabled: boolean
}

const NETWORKS: Record<string, Network> = {
  sandbox: Network.SANDBOX,
  testnet: Network.TESTNET,
  mainnet: Network.MAINNET,
}

const L1_CHAIN_ID_BY_NETWORK: Record<Network, number> = {
  [Network.MAINNET]: L1_CHAIN_ID.MAINNET,
  [Network.TESTNET]: L1_CHAIN_ID.SEPOLIA,
  [Network.SANDBOX]: L1_CHAIN_ID.LOCAL,
}

/**
 * Sandbox has no baked profile — its manifest is whatever the local
 * address-registry serves. Every other network takes the shipped
 * `OXIDE_ENV_PROFILES` entry, and `VITE_OXIDE_*` overrides any of it (a
 * locally-served manifest copy, or a different oxide stream, without a rebuild).
 */
function resolveOxideProfile(
  env: Record<string, string | undefined>,
  network: Network,
  registryUrl: string,
): OxideEnvProfile {
  const baked =
    network === Network.SANDBOX
      ? // "v4" is the key `deploySandboxOxide.ts` writes into the local manifest's
        // `versions` map — an oxide stream label, unrelated to the aztec version.
        { manifestUrl: `${registryUrl}/oxide/sandbox.json`, version: "v4" }
      : OXIDE_ENV_PROFILES[network]
  const manifestUrl = env.VITE_OXIDE_MANIFEST_URL || baked?.manifestUrl
  const version = env.VITE_OXIDE_VERSION || baked?.version
  if (!manifestUrl || !version) {
    throw new Error(
      `No oxide manifest profile for network "${network}" — set VITE_OXIDE_MANIFEST_URL ` +
        `and VITE_OXIDE_VERSION. Tag resolution, onboarding and the token address all read it.`,
    )
  }
  return {
    manifestUrl,
    version,
    expectedGitSha: env.VITE_OXIDE_EXPECTED_GIT_SHA || baked?.expectedGitSha,
  }
}

/** Fail fast on unknown values — a typo'd network must never fall through to a default. */
export function loadConfig(env: Record<string, string | undefined> = import.meta.env): WebWalletConfig {
  const rawNetwork = env.VITE_NETWORK ?? "sandbox"
  const network = NETWORKS[rawNetwork]
  if (network === undefined) {
    throw new Error(`Unknown VITE_NETWORK "${rawNetwork}" (expected sandbox|testnet|mainnet)`)
  }
  const registryUrl = env.VITE_REGISTRY_URL ?? "http://localhost:8082"
  return {
    network,
    nodeUrl: env.VITE_NODE_URL ?? "http://localhost:8080",
    registryUrl,
    addressRegistryUrl: env.VITE_ADDRESS_REGISTRY_URL ?? `${registryUrl}/addresses/latest.json`,
    oxideProfile: resolveOxideProfile(env, network, registryUrl),
    l1ChainId: L1_CHAIN_ID_BY_NETWORK[network],
    // Production ships "auth.zk.money" (via related-origins); localhost for dev/e2e.
    rpId: env.VITE_PASSKEY_RP_ID ?? "localhost",
    rpName: env.VITE_PASSKEY_RP_NAME ?? "zk.money",
    l1RpcUrl: env.VITE_L1_RPC_URL ?? "http://localhost:8545",
    // Same-origin dev-server proxy (vite.config.ts) — browsers refuse the raw
    // 5060 port (SIP, restricted).
    accountServiceUrl: env.VITE_ACCOUNT_SERVICE_URL ?? "/svc/account",
    accountServiceTestMode: env.VITE_ACCOUNT_SERVICE_TEST_MODE !== "false",
    // Same-origin proxy (vite.config.ts) to the enclave.
    enclaveUrl: env.VITE_ENCLAVE_URL ?? "/svc/enclave",
    proverEnabled: env.VITE_PROVER_ENABLED !== "false",
  }
}
