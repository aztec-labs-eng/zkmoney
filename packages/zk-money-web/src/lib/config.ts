// Build-time config, read from Vite `import.meta.env` (VITE_*). `loadConfig`
// takes the env as an argument so it is unit-testable without `import.meta`.
//
// The chainId<->network assertion fails CLOSED: a deploy that sets
// VITE_NETWORK=testnet but VITE_L1_CHAIN_ID=1 (or any mismatch) throws at
// startup rather than rendering an EIP-681 QR that advertises a testnet token
// at chainId 1 — the exact "right token, wrong chain" trap the plan calls out.

export const NETWORK_CHAIN_IDS: Record<string, number> = {
  testnet: 11155111, // Sepolia
  mainnet: 1,
}

export function assertChainMatchesNetwork(network: string, chainId: number): void {
  // "sandbox" is local dev — its L1 chainId is environment-defined (anvil 31337,
  // a Sepolia fork, etc.), so accept whatever chainId is configured. The strict
  // match only guards the production-critical testnet/mainnet confusion.
  if (network === "sandbox") return
  const expected = NETWORK_CHAIN_IDS[network]
  if (expected === undefined) {
    throw new Error(`Unknown VITE_NETWORK "${network}" (expected "sandbox", "testnet", or "mainnet")`)
  }
  if (expected !== chainId) {
    throw new Error(
      `VITE_L1_CHAIN_ID (${chainId}) does not match VITE_NETWORK "${network}" (expected ${expected})`,
    )
  }
}

export interface AppConfig {
  gatewayUrl: string
  paylinkStorageUrl: string
  baseDomain: string
  network: string
  chainId: number
  tokenAddress: `0x${string}`
}

function required(value: string | undefined, name: string): string {
  if (!value) throw new Error(`Missing required env var ${name}`)
  return value
}

export function loadConfig(env: Record<string, string | undefined>): AppConfig {
  const network = required(env.VITE_NETWORK, "VITE_NETWORK")
  const chainId = Number(required(env.VITE_L1_CHAIN_ID, "VITE_L1_CHAIN_ID"))
  if (!Number.isInteger(chainId)) throw new Error(`VITE_L1_CHAIN_ID must be an integer`)
  assertChainMatchesNetwork(network, chainId)

  return {
    gatewayUrl: required(env.VITE_GATEWAY_URL, "VITE_GATEWAY_URL"),
    paylinkStorageUrl: required(env.VITE_PAYLINK_STORAGE_URL, "VITE_PAYLINK_STORAGE_URL"),
    baseDomain: required(env.VITE_BASE_DOMAIN, "VITE_BASE_DOMAIN"),
    network,
    chainId,
    tokenAddress: required(env.VITE_TOKEN_ADDRESS, "VITE_TOKEN_ADDRESS") as `0x${string}`,
  }
}
