import {
  Network,
  TESTNET_NODE_URL,
  AZTEC_NODE_URL,
  L1_CHAIN_ID,
  L1_RPC_URL,
  SERVICE_PORTS,
} from "@obsidion/sdk"
import { z } from "zod"

export const XMTP_ENVS = ["dev", "production", "local"] as const
export type XmtpEnv = (typeof XMTP_ENVS)[number]

export const NETWORKS = [Network.SANDBOX, Network.TESTNET] as const
export type SupportedNetwork = (typeof NETWORKS)[number]

export const TEE_BACKENDS = ["local", "remote"] as const
export type TeeBackend = (typeof TEE_BACKENDS)[number]

export interface ResolvedConfig {
  ensGatewayUrl: string
  addressRegistryUrl: string
  bridgeRelayerUrl: string
  aztecNodeUrl: string
  l1RpcUrl: string
  l1ChainId: number
  l1DepositorPrivateKey?: `0x${string}`
  l1TokenAddress?: `0x${string}`
  /**
   * L1 `TEEPortal` address. Required for self-funding via the oxide bridge
   * (deposit → claim). Mirrors the relayer's `PORTAL_ADDRESS`.
   */
  portalAddress?: `0x${string}`
  /**
   * TEE signer backend used to sign the L2 claim. `local` (sandbox) builds a
   * signer from `TEE_SECP_SK`; `remote` (testnet+) connects to the enclave at
   * {@link teeEnclaveUrl}. Mirrors the relayer's `TEE_BACKEND`.
   */
  teeBackend: TeeBackend
  /** Enclave HTTP endpoint, required when `teeBackend === "remote"`. */
  teeEnclaveUrl?: string
  xmtpEnv: XmtpEnv
  rollupId: string
  network: string
  home: string
}

export interface ConfigOverrides {
  ensGatewayUrl?: string
  addressRegistryUrl?: string
  bridgeRelayerUrl?: string
  aztecNodeUrl?: string
  l1RpcUrl?: string
  l1ChainId?: string | number
  l1DepositorPrivateKey?: string
  l1TokenAddress?: string
  portalAddress?: string
  teeBackend?: string
  teeEnclaveUrl?: string
  xmtpEnv?: string
  rollupId?: string
  network?: string
  home?: string
}

const DEFAULT_SANDBOX_DEPOSITOR_PRIVATE_KEY =
  "0x59c6995e998f97a5a0044966f0945389dc9e86dae88c7a8412f4603b6b78690d" as const

const DEFAULTS: ResolvedConfig = {
  ensGatewayUrl: "http://localhost:5030",
  addressRegistryUrl: "http://localhost:8082",
  bridgeRelayerUrl: `http://localhost:${SERVICE_PORTS.bridgeRelayer}`,
  aztecNodeUrl: AZTEC_NODE_URL,
  l1RpcUrl: L1_RPC_URL.LOCAL,
  l1ChainId: L1_CHAIN_ID.LOCAL,
  l1DepositorPrivateKey: DEFAULT_SANDBOX_DEPOSITOR_PRIVATE_KEY,
  teeBackend: "local",
  xmtpEnv: "dev",
  // Empty string signals "auto-detect from Aztec node at runtime" — the mobile app
  // and ens-gateway key l2_bindings on the L1 rollup address (hex), so the CLI
  // must use the same value or resolvers return 404.
  rollupId: "",
  network: Network.SANDBOX,
  home: defaultHome(),
}

// Per-network node URL defaults. Backends (ens-gateway, address-registry,
// bridge-relayer) are still expected to run locally on testnet — see
// `packages/mobile/wallet-mobile/scripts/start-servers-testnet.sh` — so only
// the Aztec node URL switches automatically.
const NETWORK_NODE_URLS: Record<SupportedNetwork, string> = {
  [Network.SANDBOX]: AZTEC_NODE_URL,
  [Network.TESTNET]: TESTNET_NODE_URL,
}

const NETWORK_L1_RPC_URLS: Record<SupportedNetwork, string> = {
  [Network.SANDBOX]: L1_RPC_URL.LOCAL,
  [Network.TESTNET]: L1_RPC_URL.SEPOLIA,
}

const NETWORK_L1_CHAIN_IDS: Record<SupportedNetwork, number> = {
  [Network.SANDBOX]: L1_CHAIN_ID.LOCAL,
  [Network.TESTNET]: L1_CHAIN_ID.SEPOLIA,
}

export async function fetchRollupIdFromNode(aztecNodeUrl: string): Promise<string> {
  const res = await fetch(aztecNodeUrl, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      jsonrpc: "2.0",
      method: "node_getNodeInfo",
      params: [],
      id: 1,
    }),
  })
  if (!res.ok) {
    throw new Error(
      `Aztec node at ${aztecNodeUrl} returned ${res.status} for rollup lookup. Is the sandbox running?`,
    )
  }
  const body = (await res.json()) as {
    result?: { l1ContractAddresses?: { rollupAddress?: string } }
  }
  const rollupId = body.result?.l1ContractAddresses?.rollupAddress
  if (!rollupId) {
    throw new Error(`Aztec node at ${aztecNodeUrl} did not return a rollupAddress`)
  }
  return rollupId
}

function defaultHome(): string {
  const envHome = process.env.XMTP_BOT_HOME
  if (envHome && envHome.length > 0) return envHome
  const userHome = process.env.HOME ?? process.env.USERPROFILE
  if (!userHome) throw new Error("Cannot determine home directory: HOME is not set")
  return `${userHome}/.obsidion-cli`
}

const xmtpEnvSchema = z.enum(XMTP_ENVS)
const networkSchema = z.enum(NETWORKS)
const privateKeySchema = z
  .string()
  .regex(/^0x[0-9a-fA-F]{64}$/, "expected a 0x-prefixed 32-byte private key")
const ethAddressSchema = z
  .string()
  .regex(/^0x[0-9a-fA-F]{40}$/, "expected a 0x-prefixed 20-byte Ethereum address")

function optionalPrivateKey(value: string | undefined): `0x${string}` | undefined {
  if (!value) return undefined
  const parsed = privateKeySchema.safeParse(value)
  if (!parsed.success) {
    throw new Error(`Invalid L1 depositor private key: ${parsed.error.issues[0]?.message}`)
  }
  return parsed.data as `0x${string}`
}

function optionalEthAddress(value: string | undefined): `0x${string}` | undefined {
  if (!value) return undefined
  const parsed = ethAddressSchema.safeParse(value)
  if (!parsed.success) {
    throw new Error(`Invalid L1 token address: ${parsed.error.issues[0]?.message}`)
  }
  return parsed.data as `0x${string}`
}

function parseL1ChainId(value: string | number | undefined, fallback: number): number {
  if (value === undefined) return fallback
  const parsed = typeof value === "number" ? value : Number(value)
  if (!Number.isInteger(parsed) || parsed <= 0) {
    throw new Error(`Invalid L1 chain id "${value}"`)
  }
  return parsed
}

export function resolveConfig(overrides: ConfigOverrides = {}): ResolvedConfig {
  const envFromVar = process.env.XMTP_BOT_ENV
  const envCandidate = overrides.xmtpEnv ?? envFromVar ?? DEFAULTS.xmtpEnv
  const parsedEnv = xmtpEnvSchema.safeParse(envCandidate)
  if (!parsedEnv.success) {
    throw new Error(
      `Invalid XMTP env "${envCandidate}". Expected one of: ${XMTP_ENVS.join(", ")}`,
    )
  }

  const networkCandidate = overrides.network ?? process.env.NETWORK ?? DEFAULTS.network
  const parsedNetwork = networkSchema.safeParse(networkCandidate)
  if (!parsedNetwork.success) {
    throw new Error(
      `Invalid network "${networkCandidate}". Expected one of: ${NETWORKS.join(", ")}`,
    )
  }

  const network = parsedNetwork.data
  const l1DepositorPrivateKey =
    optionalPrivateKey(overrides.l1DepositorPrivateKey) ??
    optionalPrivateKey(process.env.L1_DEPOSITOR_PRIVATE_KEY) ??
    optionalPrivateKey(process.env.DEPOSITOR_PRIVATE_KEY) ??
    (network === Network.SANDBOX ? DEFAULT_SANDBOX_DEPOSITOR_PRIVATE_KEY : undefined)

  const teeBackendCandidate = (
    overrides.teeBackend ??
    process.env.TEE_BACKEND ??
    "local"
  ).trim()
  const parsedTeeBackend = z.enum(TEE_BACKENDS).safeParse(teeBackendCandidate)
  if (!parsedTeeBackend.success) {
    throw new Error(
      `Invalid TEE_BACKEND "${teeBackendCandidate}". Expected one of: ${TEE_BACKENDS.join(", ")}`,
    )
  }

  return {
    ensGatewayUrl:
      overrides.ensGatewayUrl ?? process.env.ENS_GATEWAY_URL ?? DEFAULTS.ensGatewayUrl,
    addressRegistryUrl:
      overrides.addressRegistryUrl ??
      process.env.ADDRESS_REGISTRY_URL ??
      DEFAULTS.addressRegistryUrl,
    bridgeRelayerUrl:
      overrides.bridgeRelayerUrl ??
      process.env.BRIDGE_RELAYER_URL ??
      process.env.RELAYER_URL ??
      DEFAULTS.bridgeRelayerUrl,
    aztecNodeUrl:
      overrides.aztecNodeUrl ??
      process.env.AZTEC_NODE_URL ??
      NETWORK_NODE_URLS[network],
    l1RpcUrl: overrides.l1RpcUrl ?? process.env.L1_RPC_URL ?? NETWORK_L1_RPC_URLS[network],
    l1ChainId: parseL1ChainId(
      overrides.l1ChainId ?? process.env.L1_CHAIN_ID,
      NETWORK_L1_CHAIN_IDS[network],
    ),
    l1DepositorPrivateKey,
    l1TokenAddress: optionalEthAddress(overrides.l1TokenAddress ?? process.env.L1_TOKEN_ADDRESS),
    portalAddress: optionalEthAddress(overrides.portalAddress ?? process.env.PORTAL_ADDRESS),
    teeBackend: parsedTeeBackend.data,
    teeEnclaveUrl:
      overrides.teeEnclaveUrl ?? process.env.TEE_ENCLAVE_HTTP_URL ?? process.env.TEE_ENCLAVE_URL,
    xmtpEnv: parsedEnv.data,
    rollupId: overrides.rollupId ?? process.env.ROLLUP_ID ?? DEFAULTS.rollupId,
    network,
    home: overrides.home ?? DEFAULTS.home,
  }
}
