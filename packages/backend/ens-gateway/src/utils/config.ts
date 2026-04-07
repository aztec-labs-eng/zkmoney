/**
 * ENS Gateway Configuration
 *
 * Reads environment variables with sensible defaults for local development.
 */

// TODO: Include the correct rollupid as fallback

export interface GatewayConfig {
  /** Private key for signing CCIP-Read responses */
  signerPrivateKey: `0x${string}`
  /** L1 RPC URL */
  l1RpcUrl: string
  /** L1 chain ID */
  l1ChainId: bigint
  /** Rollup ID */
  rollupId: string
  /** StealthDepositFactory address */
  factoryAddress: `0x${string}`
  /** ObsidionTokenPortal address */
  portalAddress: `0x${string}`
  /** ERC20 token address */
  tokenAddress: `0x${string}`
  /** Bridge relayer URL for /sweep-stealth */
  relayerUrl: string
  /** Server port */
  port: number
  /** Seconds before signed response expires */
  responseTtl: number
  /** Milliseconds between sweep poll ticks */
  sweepPollInterval: number
  /**
   * Hard-stale timeout for sweeping records. After this many ms in the
   * sweeping state, the reconcile loop resets the record back to pending
   * regardless of whether the relayer is reachable. Default 10 minutes.
   */
  sweepStaleAfterMs: number
  /** Milliseconds between reconcile loop ticks. Default 30 seconds. */
  sweepReconcileInterval: number
  /** On-chain resolver address (used in signature domain) */
  resolverAddress: `0x${string}`
  /** Whether Apple App Attest verification is enabled */
  APP_ATTEST_ENABLED: boolean
  /** Whether the server is running in test mode (skips attest checks) */
  IS_TEST_MODE: boolean
  /** When true, only mount L2 tag routes — skip all L1 stealth/CCIP infrastructure */
  TAG_RESOLVER_ONLY: boolean
  /** Override the Apple App Attest Root CA PEM (for testing with mock CA) */
  APP_ATTEST_ROOT_CA_PEM?: string
  /** Override the App ID used for rpIdHash verification (for testing) */
  APP_ATTEST_APP_ID?: string
}

const DUMMY_HEX = "0x0000000000000000000000000000000000000000" as `0x${string}`
const DUMMY_KEY =
  "0x0000000000000000000000000000000000000000000000000000000000000001" as `0x${string}`

export function loadConfig(): GatewayConfig {
  const tagResolverOnly = process.env.TAG_RESOLVER_ONLY === "true"

  if (tagResolverOnly) {
    return {
      signerPrivateKey: DUMMY_KEY,
      l1RpcUrl: "",
      l1ChainId: 0n,
      rollupId: "",
      factoryAddress: DUMMY_HEX,
      portalAddress: DUMMY_HEX,
      tokenAddress: DUMMY_HEX,
      relayerUrl: "",
      port: parseInt(process.env.PORT ?? "5030", 10),
      responseTtl: 0,
      sweepPollInterval: 999_999_999,
      sweepStaleAfterMs: 999_999_999,
      sweepReconcileInterval: 999_999_999,
      resolverAddress: DUMMY_HEX,
      APP_ATTEST_ENABLED: process.env.APP_ATTEST_ENABLED === "true",
      IS_TEST_MODE: process.env.IS_TEST_MODE === "true",
      TAG_RESOLVER_ONLY: true,
    }
  }

  const signerPrivateKey = process.env.GATEWAY_SIGNER_PRIVATE_KEY as `0x${string}`
  if (!signerPrivateKey) throw new Error("GATEWAY_SIGNER_PRIVATE_KEY is required")

  const factoryAddress = process.env.FACTORY_ADDRESS as `0x${string}`
  if (!factoryAddress) throw new Error("FACTORY_ADDRESS is required")

  const portalAddress = process.env.PORTAL_ADDRESS as `0x${string}`
  if (!portalAddress) throw new Error("PORTAL_ADDRESS is required")

  const tokenAddress = process.env.TOKEN_ADDRESS as `0x${string}`
  if (!tokenAddress) throw new Error("TOKEN_ADDRESS is required")

  const resolverAddress = process.env.RESOLVER_ADDRESS as `0x${string}`
  if (!resolverAddress) throw new Error("RESOLVER_ADDRESS is required")

  return {
    signerPrivateKey,
    l1RpcUrl: process.env.L1_RPC_URL ?? "http://localhost:8545",
    l1ChainId: BigInt(process.env.L1_CHAIN_ID ?? "31337"),
    rollupId: process.env.ROLLUP_ID ?? "",
    factoryAddress,
    portalAddress,
    tokenAddress,
    relayerUrl: process.env.RELAYER_URL ?? "http://localhost:3457",
    port: parseInt(process.env.PORT ?? "5030", 10),
    responseTtl: parseInt(process.env.RESPONSE_TTL ?? "300", 10),
    sweepPollInterval: parseInt(process.env.SWEEP_POLL_INTERVAL ?? "15000", 10),
    sweepStaleAfterMs: parseInt(process.env.SWEEP_STALE_AFTER_MS ?? "600000", 10),
    sweepReconcileInterval: parseInt(process.env.SWEEP_RECONCILE_INTERVAL ?? "30000", 10),
    resolverAddress,
    APP_ATTEST_ENABLED: process.env.APP_ATTEST_ENABLED === "true",
    IS_TEST_MODE: process.env.IS_TEST_MODE === "true",
    TAG_RESOLVER_ONLY: false,
  }
}
