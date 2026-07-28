import { Network } from "@obsidion/sdk"

export type WebWalletConfig = {
  network: Network
  nodeUrl: string
  /** address-registry base URL (contract addresses + sandbox oxide manifest). */
  registryUrl: string
  rpId: string
  rpName: string
  l1RpcUrl: string
  accountServiceUrl: string
  /** TEE enclave base URL (co-signer for asserted-token operations). */
  enclaveUrl: string
  /** oxide manifest version key (versions.<key> in the env registry). */
  oxideVersion: string
  /** Real WASM proving in the browser (overrides the per-network default). */
  proverEnabled: boolean
}

const NETWORKS: Record<string, Network> = {
  sandbox: Network.SANDBOX,
  testnet: Network.TESTNET,
  mainnet: Network.MAINNET,
}

/** Fail fast on unknown values — a typo'd network must never fall through to a default. */
export function loadConfig(env: Record<string, string | undefined> = import.meta.env): WebWalletConfig {
  const rawNetwork = env.VITE_NETWORK ?? "sandbox"
  const network = NETWORKS[rawNetwork]
  if (network === undefined) {
    throw new Error(`Unknown VITE_NETWORK "${rawNetwork}" (expected sandbox|testnet|mainnet)`)
  }
  return {
    network,
    nodeUrl: env.VITE_NODE_URL ?? "http://localhost:8080",
    registryUrl: env.VITE_REGISTRY_URL ?? "http://localhost:8082",
    // Production ships "auth.zk.money" (via related-origins); localhost for dev/e2e.
    rpId: env.VITE_PASSKEY_RP_ID ?? "localhost",
    rpName: env.VITE_PASSKEY_RP_NAME ?? "zk.money",
    l1RpcUrl: env.VITE_L1_RPC_URL ?? "http://localhost:8545",
    // Same-origin dev-server proxy (vite.config.ts) — browsers refuse the raw
    // 5060 port (SIP, restricted).
    accountServiceUrl: env.VITE_ACCOUNT_SERVICE_URL ?? "/svc/account",
    // Same-origin proxy (vite.config.ts) to the sandbox mock enclave.
    enclaveUrl: env.VITE_ENCLAVE_URL ?? "/svc/enclave",
    oxideVersion: env.VITE_OXIDE_VERSION ?? "v4",
    proverEnabled: env.VITE_PROVER_ENABLED !== "false",
  }
}
