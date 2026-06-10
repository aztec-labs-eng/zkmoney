/**
 * Standalone L1 sweeper entrypoint — one fully independent relayer instance.
 *
 * Run two (or N) of these, each with its own L1 EOA, to get multiple
 * independent relayers: separate EOAs (separate nonce spaces), no shared state,
 * coordinated by rendezvous (§3) with CREATE2 chain-dedup as the backstop. See
 * docs/proposals/decentralized-relayer.md.
 *
 * L1-only: imports `SweepManager` and nothing else from the bridge stack — no
 * PXE, no L2 account, no claim. The claim is handled elsewhere (lazy
 * self-claim / the existing eager relayer during transition).
 *
 * Signer (provide exactly one — same image serves first-party and external):
 *   RELAYER_PRIVATE_KEY  - raw L1 key (external operators / dev). Simplest.
 *   L1_EOA_KMS_KEY_ARN   - AWS KMS key (first-party). AWS SDK loaded only then.
 *
 * Required env:
 *   L1_RPC_URL           - L1 RPC endpoint
 *   GATEWAY_URL          - base URL of the ens-gateway exposing /pending-sweeps
 *   L1_WS_URL            - (optional) L1 WebSocket for low-latency funding events;
 *                          falls back to HTTP block-polling when unset
 *
 * Config — registry is the source of truth, env is a local override/fallback:
 *   ADDRESS_REGISTRY_URL - registry for l1Addresses + relayers[] (recommended)
 *   NETWORK              - registry network key (default derived from chain)
 *   FACTORY_ADDRESS / PORTAL_ADDRESS / L1_TOKEN_ADDRESS - override the registry
 *   RELAYER_SET          - comma-separated EOAs (LOCAL fallback when the
 *                          registry has no relayers[] for this network)
 *
 * Optional env:
 *   L1_CHAIN_ID          - default LOCAL (anvil/sandbox); 11155111 for Sepolia
 *   SWEEP_POLL_INTERVAL_MS - reconcile-tick interval (default 5000); funding is
 *                          event-driven, so this is the safety-net cadence
 *   MIN_SWEEP_BALANCE    - raw token units floor before sweeping (default 1)
 *   STEAL_TIMEOUT_MS     - backup steal delay per rank (default 20000)
 *   LOG_SCAN_CHUNK_BLOCKS / LOG_SCAN_LOOKBACK_BLOCKS - forwarded to SweepManager
 *   RELAYER_HEADERS      - JSON object of extra headers for the gateway fetch
 */

import dotenv from "dotenv"
import { SweepManager } from "@obsidion/l1-bridge"
import { AztecAddress } from "@aztec/aztec.js/addresses"
import { createLogger, type Logger } from "@aztec/foundation/log"
import { foundry, sepolia } from "viem/chains"
import { privateKeyToAccount } from "viem/accounts"
import type { Address, Hex, LocalAccount } from "viem"
import { L1_CHAIN_ID as CORE_L1_CHAIN_ID } from "@obsidion/core/constants"
import { Sweeper } from "./src/sweeper/Sweeper.js"
import { fetchPendingSweeps } from "./src/sweeper/PendingSweepsClient.js"
import { fetchRegistry, relayerSetFor, l1AddressesFor, type RegistryPayload } from "./src/sweeper/registry.js"
import { watchFunding } from "./src/sweeper/fundingWatcher.js"

dotenv.config({ path: [".env", "../.env"] })

function required(name: string): string {
  const value = process.env[name]
  if (!value) throw new Error(`${name} is required`)
  return value
}

function parseHeaders(raw: string | undefined): Record<string, string> | undefined {
  if (!raw) return undefined
  try {
    return JSON.parse(raw) as Record<string, string>
  } catch {
    throw new Error("RELAYER_HEADERS must be a JSON object")
  }
}

function errMsg(err: unknown): string {
  return err instanceof Error ? err.message : String(err)
}

/**
 * Resolve the L1 signer. Exactly one of the two env vars must be set. KMS is
 * lazy-imported so env-key operators (the common external case) never load the
 * AWS SDK — keeps a minimal external image lean.
 */
async function resolveSigner(logger: Logger): Promise<LocalAccount> {
  const kmsKeyArn = process.env.L1_EOA_KMS_KEY_ARN
  const privateKey = process.env.RELAYER_PRIVATE_KEY as Hex | undefined
  if (kmsKeyArn && privateKey) {
    throw new Error("set only one of L1_EOA_KMS_KEY_ARN or RELAYER_PRIVATE_KEY")
  }
  if (kmsKeyArn) {
    const { createKmsAccount } = await import("./src/utils/kmsAccount.js")
    logger.info("signer: AWS KMS")
    return createKmsAccount({ keyArn: kmsKeyArn })
  }
  if (privateKey) {
    logger.info("signer: raw private key")
    return privateKeyToAccount(privateKey)
  }
  throw new Error("one of L1_EOA_KMS_KEY_ARN or RELAYER_PRIVATE_KEY is required")
}

async function main() {
  const logger = createLogger("Sweeper")

  const account = await resolveSigner(logger)
  const eoa = account.address as Address

  const l1RpcUrl = required("L1_RPC_URL")
  const gatewayUrl = required("GATEWAY_URL")
  const l1ChainId = BigInt(process.env.L1_CHAIN_ID ?? String(CORE_L1_CHAIN_ID.LOCAL))
  const chain = l1ChainId === BigInt(CORE_L1_CHAIN_ID.SEPOLIA) ? sepolia : foundry
  const network =
    process.env.NETWORK ?? (l1ChainId === BigInt(CORE_L1_CHAIN_ID.SEPOLIA) ? "testnet" : "sandbox")
  const pollIntervalMs = Number(process.env.SWEEP_POLL_INTERVAL_MS ?? 5000)
  const minSweepBalance = process.env.MIN_SWEEP_BALANCE ? BigInt(process.env.MIN_SWEEP_BALANCE) : 1n
  const stealTimeoutMs = Number(process.env.STEAL_TIMEOUT_MS ?? 20000)

  // Single source of truth: pull addresses + relayer set from the registry once;
  // env vars are local-only overrides/fallback.
  const registryUrl = process.env.ADDRESS_REGISTRY_URL
  let registry: RegistryPayload = {}
  if (registryUrl) {
    try {
      registry = await fetchRegistry(registryUrl)
      logger.info(`registry loaded from ${registryUrl}`)
    } catch (err) {
      logger.warn(`registry fetch failed (${errMsg(err)}); relying on env`)
    }
  }

  // L1 addresses: env override, else registry.
  const regAddr = l1AddressesFor(registry, network)
  const factoryAddress = (process.env.FACTORY_ADDRESS ?? regAddr.factory) as Address | undefined
  const portalAddress = (process.env.PORTAL_ADDRESS ?? regAddr.portal) as Address | undefined
  const tokenAddress = (process.env.L1_TOKEN_ADDRESS ?? regAddr.token) as Address | undefined
  if (!factoryAddress || !portalAddress || !tokenAddress) {
    throw new Error(
      `missing L1 addresses for ${network} — provide via the registry (l1Addresses) or ` +
        `FACTORY_ADDRESS / PORTAL_ADDRESS / L1_TOKEN_ADDRESS`,
    )
  }

  // Rendezvous set: registry is source of truth; RELAYER_SET env is the local
  // fallback. Defensively ensure self is in the set, else this instance would
  // never rank primary.
  let relayerSet = relayerSetFor(registry, network)
  if (relayerSet.length > 0) {
    logger.info(`relayer set from registry: ${relayerSet.length} member(s) for ${network}`)
  } else if (process.env.RELAYER_SET) {
    relayerSet = process.env.RELAYER_SET.split(",")
      .map((s) => s.trim())
      .filter(Boolean) as Address[]
    logger.info(`relayer set from RELAYER_SET env (local fallback): ${relayerSet.length} member(s)`)
  }
  if (!relayerSet.some((a) => a.toLowerCase() === eoa.toLowerCase())) {
    if (relayerSet.length > 0) logger.warn(`relayer set did not include this EOA (${eoa}); adding it`)
    relayerSet.push(eoa)
  }

  const sweepManager = new SweepManager({
    l1RpcUrl,
    chainId: l1ChainId,
    factoryAddress,
    portalAddress,
    tokenAddress,
    // Unused by the sweep leg (it's a claim-only field); zero satisfies the type.
    l2BridgeAddress: AztecAddress.ZERO,
    logScanChunkBlocks: process.env.LOG_SCAN_CHUNK_BLOCKS
      ? Number(process.env.LOG_SCAN_CHUNK_BLOCKS)
      : undefined,
    logScanLookbackBlocks: process.env.LOG_SCAN_LOOKBACK_BLOCKS
      ? Number(process.env.LOG_SCAN_LOOKBACK_BLOCKS)
      : undefined,
  })
  // viem + @aztec/viem fork each other's types; the casts mirror BridgeService.
  sweepManager.setRelayerAccount(account as never, chain as never)

  logger.info("=".repeat(60))
  logger.info(`Standalone L1 Sweeper — EOA ${eoa}`)
  logger.info(`  chain=${l1ChainId} network=${network} gateway=${gatewayUrl} poll=${pollIntervalMs}ms`)
  logger.info(`  relayerSet=${relayerSet.length} stealTimeout=${stealTimeoutMs}ms`)
  logger.info("=".repeat(60))

  const headers = parseHeaders(process.env.RELAYER_HEADERS)
  const sweeper = new Sweeper({
    sweepManager,
    fetchIntents: () => fetchPendingSweeps(gatewayUrl, headers),
    // Event-driven funding detection. Uses L1_WS_URL when set (lower latency),
    // else HTTP block-polling. The reconcile tick is the correctness net.
    subscribeFunding: (onFunded) =>
      watchFunding({ l1RpcUrl, l1WsUrl: process.env.L1_WS_URL, tokenAddress, logger }, onFunded),
    logger,
    label: eoa,
    pollIntervalMs,
    minSweepBalance,
    selfEoa: eoa,
    relayerSet,
    stealTimeoutMs,
  })

  sweeper.start()

  const shutdown = () => {
    logger.info("[Sweeper] shutting down")
    sweeper.stop()
    process.exit(0)
  }
  process.on("SIGINT", shutdown)
  process.on("SIGTERM", shutdown)
}

main().catch((err) => {
  console.error(err)
  process.exit(1)
})
