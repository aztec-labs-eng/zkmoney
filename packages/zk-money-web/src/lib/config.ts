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
  const expected = NETWORK_CHAIN_IDS[network]
  if (expected === undefined) {
    throw new Error(`Unknown VITE_NETWORK "${network}" (expected "testnet" or "mainnet")`)
  }
  if (expected !== chainId) {
    throw new Error(
      `VITE_L1_CHAIN_ID (${chainId}) does not match VITE_NETWORK "${network}" (expected ${expected})`,
    )
  }
}

export interface AppConfig {
  gatewayUrl: string
  registryUrl: string
  baseDomain: string
  network: string
  chainId: number
  signerAddress: `0x${string}`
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
    registryUrl: required(env.VITE_ADDRESS_REGISTRY_URL, "VITE_ADDRESS_REGISTRY_URL"),
    baseDomain: required(env.VITE_BASE_DOMAIN, "VITE_BASE_DOMAIN"),
    network,
    chainId,
    signerAddress: required(env.VITE_SIGNER_ADDRESS, "VITE_SIGNER_ADDRESS") as `0x${string}`,
  }
}
