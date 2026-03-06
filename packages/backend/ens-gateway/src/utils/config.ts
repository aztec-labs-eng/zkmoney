/**
 * ENS Gateway Configuration
 *
 * Reads environment variables with sensible defaults for local development.
 */

export interface GatewayConfig {
  /** Private key for signing CCIP-Read responses */
  signerPrivateKey: `0x${string}`
  /** L1 RPC URL */
  l1RpcUrl: string
  /** L1 chain ID */
  l1ChainId: bigint
  /** StealthDepositFactory address */
  factoryAddress: `0x${string}`
  /** ObsidionTokenPortal address */
  portalAddress: `0x${string}`
  /** ERC20 token address */
  tokenAddress: `0x${string}`
  /** Protocol-owned refund address for StealthDeposit.recover() (optional — per-user refund addresses are now derived from viewing keys) */
  refundAddress?: `0x${string}`
  /** Bridge relayer URL for /sweep-stealth */
  relayerUrl: string
  /** Server port */
  port: number
  /** Seconds before signed response expires */
  responseTtl: number
  /** Milliseconds between sweep poll ticks */
  sweepPollInterval: number
  /** On-chain resolver address (used in signature domain) */
  resolverAddress: `0x${string}`
}

export function loadConfig(): GatewayConfig {
  const signerPrivateKey = process.env.GATEWAY_SIGNER_PRIVATE_KEY as `0x${string}`
  if (!signerPrivateKey) throw new Error("GATEWAY_SIGNER_PRIVATE_KEY is required")

  const factoryAddress = process.env.FACTORY_ADDRESS as `0x${string}`
  if (!factoryAddress) throw new Error("FACTORY_ADDRESS is required")

  const portalAddress = process.env.PORTAL_ADDRESS as `0x${string}`
  if (!portalAddress) throw new Error("PORTAL_ADDRESS is required")

  const tokenAddress = process.env.TOKEN_ADDRESS as `0x${string}`
  if (!tokenAddress) throw new Error("TOKEN_ADDRESS is required")

  const refundAddress = process.env.REFUND_ADDRESS as `0x${string}` | undefined

  const resolverAddress = process.env.RESOLVER_ADDRESS as `0x${string}`
  if (!resolverAddress) throw new Error("RESOLVER_ADDRESS is required")

  return {
    signerPrivateKey,
    l1RpcUrl: process.env.L1_RPC_URL ?? "http://localhost:8545",
    l1ChainId: BigInt(process.env.L1_CHAIN_ID ?? "31337"),
    factoryAddress,
    portalAddress,
    tokenAddress,
    refundAddress,
    relayerUrl: process.env.RELAYER_URL ?? "http://localhost:3457",
    port: parseInt(process.env.PORT ?? "5030", 10),
    responseTtl: parseInt(process.env.RESPONSE_TTL ?? "300", 10),
    sweepPollInterval: parseInt(process.env.SWEEP_POLL_INTERVAL ?? "15000", 10),
    resolverAddress,
  }
}
