import {
  Network,
  CONTRACT_SERVICE_VERSION,
  AZTEC_NODE_URL,
  L1_CHAIN_ID,
  L1_RPC_URL,
  SERVICE_PORTS,
} from "@obsidion/core/constants"

/**
 * ENS Gateway Configuration
 *
 * Reads environment variables with sensible defaults for local development.
 * L1 addresses can come from env vars OR from the address registry via ContractService.
 */

export interface GatewayConfig {
  /**
   * Private key for signing CCIP-Read responses. Exactly one of
   * signerPrivateKey or signerKmsKeyArn must be set; SigningService picks
   * the right viem Account shape. Dev tiers use the raw key (loaded from
   * SSM via loadSecretsIntoEnv); staging/prod set the KMS arn instead so
   * the secp256k1 private material never leaves the HSM.
   */
  signerPrivateKey?: `0x${string}`
  /** AWS KMS key ARN for signing CCIP-Read responses (production-shape). */
  signerKmsKeyArn?: string
  /** L1 RPC URL */
  l1RpcUrl: string
  /**
   * L1 WebSocket URL used by TransferListener to subscribe to bridge-token
   * Transfer events. When unset, the listener falls back to HTTP polling
   * (slower detection but still functional for local anvil / unit tests).
   */
  l1WsUrl?: string
  /** L1 chain ID */
  l1ChainId: bigint
  /** Rollup ID */
  rollupId: string
  /** StealthDepositFactory address */
  factoryAddress: `0x${string}`
  /** TEEPortal address */
  portalAddress: `0x${string}`
  /** ERC20 token address */
  tokenAddress: `0x${string}`
  /** Bridge relayer URL for /sweep-stealth */
  relayerUrl: string
  /**
   * Extra headers sent on every relayer request. Carries the dev tier's
   * CloudFront edge gate secret (`X-Obsidion-Client`); undefined for local
   * sandbox and any tier whose relayer is not behind a shared-secret gate.
   * Mirrors the mobile client's `RELAYER_HEADERS` shape in
   * `packages/mobile/wallet-mobile/src/config.ts`.
   */
  relayerHeaders?: Record<string, string>
  /** Server port */
  port: number
  /** Seconds before signed response expires */
  responseTtl: number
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
  /**
   * Whether the embedded SweepPoller runs inside the HTTP process. Default true
   * preserves the historical single-process shape. Set false on the HTTP service
   * when the poller runs as its own ECS worker (see iac/modules/ecs-worker).
   */
  SWEEP_POLLER_ENABLED: boolean
  /**
   * Whether the gateway eagerly pushes sweeps to the single configured relayer:
   * TransferListener `POST /sweep` on funding + SweepPoller reconcile of that
   * relayer's job status. Default true (the alpha single-relayer path). Set
   * false once the decentralized sweeper fleet is live — the fleet self-serves
   * from `/pending-sweeps` and DeployListener marks rows swept from the chain
   * `StealthDepositDeployed` event, so the eager push becomes redundant. Optional
   * so only `=== false` disables; absent/anything-else keeps eager dispatch on.
   */
  GATEWAY_EAGER_SWEEP_ENABLED?: boolean
  /** Override the Apple App Attest Root CA PEM (for testing with mock CA) */
  APP_ATTEST_ROOT_CA_PEM?: string
  /** Override the App ID used for rpIdHash verification (for testing) */
  APP_ATTEST_APP_ID?: string
}

const DUMMY_HEX = "0x0000000000000000000000000000000000000000" as `0x${string}`
const DUMMY_KEY =
  "0x0000000000000000000000000000000000000000000000000000000000000001" as `0x${string}`

// The on-chain OffchainResolver address that the gateway uses as the
// signature domain (see SigningService.ts). Source of truth is the SSM-backed
// env var `RESOLVER_ADDRESS` written by deploy-ens-dev; we fall back to the
// address registry's `l1.resolver` for backward compatibility, and finally
// to DUMMY_HEX to keep the service bootable when ENS hasn't been wired up.
// The placeholder string "REPLACE" (the Terraform-managed SSM shell default)
// is treated as "unset".
function pickResolverAddress(
  envValue: string | undefined,
  registryValue: string | undefined,
): `0x${string}` {
  const isAddress = (v: unknown): v is `0x${string}` =>
    typeof v === "string" && /^0x[0-9a-fA-F]{40}$/.test(v)
  if (isAddress(envValue)) return envValue
  if (isAddress(registryValue)) return registryValue
  return DUMMY_HEX
}

// Any truthy L1_WS_URL takes the ws branch in TransferListener, so an
// https:// value (or the SSM "REPLACE" sentinel) silently kills live
// Transfer detection. Fail the boot instead.
function validateWsUrl(url: string | undefined): string | undefined {
  if (!url) return undefined
  if (!/^wss?:\/\//.test(url)) {
    throw new Error(`L1_WS_URL must start with ws:// or wss:// (got "${url}")`)
  }
  return url
}

export async function loadConfig(): Promise<GatewayConfig> {
  const tagResolverOnly = process.env.TAG_RESOLVER_ONLY === "true"

  if (tagResolverOnly) {
    return {
      signerPrivateKey: DUMMY_KEY,
      l1RpcUrl: "",
      l1WsUrl: undefined,
      l1ChainId: 0n,
      rollupId: "",
      factoryAddress: DUMMY_HEX,
      portalAddress: DUMMY_HEX,
      tokenAddress: DUMMY_HEX,
      relayerUrl: "",
      port: process.env.PORT ? parseInt(process.env.PORT, 10) : SERVICE_PORTS.ensGateway,
      responseTtl: 0,
      sweepStaleAfterMs: 999_999_999,
      sweepReconcileInterval: 999_999_999,
      resolverAddress: DUMMY_HEX,
      APP_ATTEST_ENABLED: process.env.APP_ATTEST_ENABLED === "true",
      IS_TEST_MODE: process.env.IS_TEST_MODE === "true",
      TAG_RESOLVER_ONLY: true,
      SWEEP_POLLER_ENABLED: false,
    }
  }

  // Accept either a raw private key (dev tier) or a KMS key ARN (staging /
  // prod) — exactly one must be set. SigningService picks the right viem
  // Account shape based on which one is populated.
  const signerPrivateKey = process.env.GATEWAY_SIGNER_PRIVATE_KEY as `0x${string}` | undefined
  const signerKmsKeyArn = process.env.GATEWAY_SIGNER_KMS_KEY_ARN
  if (!signerPrivateKey && !signerKmsKeyArn) {
    throw new Error(
      "GATEWAY_SIGNER_PRIVATE_KEY or GATEWAY_SIGNER_KMS_KEY_ARN is required",
    )
  }

  // L1 addresses: always from ContractService (address registry is the source of truth).
  // The package id is held in a variable so vitest/vite cannot statically resolve it —
  // tests that never call loadConfig() never trigger @obsidion/contracts resolution, and
  // CI can skip building its dist/. Node's ESM resolver handles it at runtime in prod.
  // Note: Network and CONTRACT_SERVICE_VERSION come from @obsidion/core (artifact-free)
  // via static import — only ContractService and NodeContractServiceStorage stay deferred.
  const contractsPkg = "@obsidion/contracts"
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const { ContractService, NodeContractServiceStorage } = (await import(contractsPkg)) as any
  const network = process.env.NETWORK ?? Network.SANDBOX
  const registryUrl = process.env.ADDRESS_REGISTRY_URL
  const storage = new NodeContractServiceStorage(CONTRACT_SERVICE_VERSION, network)
  const cs = ContractService.getInstance(
    storage,
    undefined,
    undefined,
    network,
    undefined,
    registryUrl,
  )
  const l1 = await cs.getL1Addresses()
  // Reset singleton so full initialization by another consumer isn't blocked
  ContractService.resetInstance()

  console.log(`  L1 addresses loaded from ContractService (${network})`)

  // Fetch rollupId from Aztec node if not set via env
  let rollupId = process.env.ROLLUP_ID ?? ""
  if (!rollupId) {
    const aztecNodeUrl = process.env.AZTEC_NODE_URL ?? AZTEC_NODE_URL
    try {
      const nodeRes = await fetch(aztecNodeUrl, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ jsonrpc: "2.0", method: "node_getNodeInfo", params: [], id: 1 }),
      })
      const nodeData = await nodeRes.json()
      rollupId = nodeData?.result?.l1ContractAddresses?.rollupAddress ?? ""
      if (rollupId) {
        console.log(`  Rollup ID fetched from Aztec node: ${rollupId}`)
      }
    } catch (err) {
      console.warn(`  Could not fetch rollup ID from Aztec node:`, err)
    }
  }

  return {
    signerPrivateKey,
    signerKmsKeyArn,
    l1RpcUrl:
      process.env.L1_RPC_URL ??
      (network === Network.SANDBOX
        ? process.env.L1_RPC_URL_SANDBOX
        : process.env.L1_RPC_URL_TESTNET) ??
      L1_RPC_URL.LOCAL,
    l1WsUrl: validateWsUrl(process.env.L1_WS_URL),
    l1ChainId: process.env.L1_CHAIN_ID
      ? BigInt(process.env.L1_CHAIN_ID)
      : BigInt(L1_CHAIN_ID.LOCAL),
    rollupId,
    factoryAddress: l1.factory as `0x${string}`,
    portalAddress: l1.portal as `0x${string}`,
    tokenAddress: l1.token as `0x${string}`,
    relayerUrl: process.env.RELAYER_URL ?? `http://localhost:${SERVICE_PORTS.bridgeRelayer}`,
    relayerHeaders: process.env.RELAYER_CLIENT_SECRET
      ? { "X-Obsidion-Client": process.env.RELAYER_CLIENT_SECRET }
      : undefined,
    port: process.env.PORT ? parseInt(process.env.PORT, 10) : SERVICE_PORTS.ensGateway,
    responseTtl: parseInt(process.env.RESPONSE_TTL ?? "300", 10),
    sweepStaleAfterMs: parseInt(process.env.SWEEP_STALE_AFTER_MS ?? "600000", 10),
    sweepReconcileInterval: parseInt(process.env.SWEEP_RECONCILE_INTERVAL ?? "30000", 10),
    resolverAddress: pickResolverAddress(process.env.RESOLVER_ADDRESS, l1.resolver),
    APP_ATTEST_ENABLED: process.env.APP_ATTEST_ENABLED === "true",
    IS_TEST_MODE: process.env.IS_TEST_MODE === "true",
    TAG_RESOLVER_ONLY: false,
    SWEEP_POLLER_ENABLED: process.env.SWEEP_POLLER_ENABLED !== "false",
    GATEWAY_EAGER_SWEEP_ENABLED: process.env.GATEWAY_EAGER_SWEEP_ENABLED !== "false",
  }
}
