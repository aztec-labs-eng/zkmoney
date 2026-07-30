import { Network, TESTNET_NODE_URL, AZTEC_NODE_URL } from "@obsidion/sdk"
import { z } from "zod"

export const XMTP_ENVS = ["dev", "production", "local"] as const
export type XmtpEnv = (typeof XMTP_ENVS)[number]

export const NETWORKS = [Network.SANDBOX, Network.TESTNET] as const
export type SupportedNetwork = (typeof NETWORKS)[number]

export interface ResolvedConfig {
  ensGatewayUrl: string
  addressRegistryUrl: string
  aztecNodeUrl: string
  /** L1 RPC for Registry tag resolution (forward-resolves sender tags). */
  l1RpcUrl: string
  l1ChainId: number
  /** Oxide manifest the Registry resolver reads (registry address, ensDomain, rollupVersion). */
  oxideManifestUrl: string
  oxideManifestVersion: string
  xmtpEnv: XmtpEnv
  rollupId: string
  network: string
  home: string
}

export interface ConfigOverrides {
  ensGatewayUrl?: string
  addressRegistryUrl?: string
  aztecNodeUrl?: string
  l1RpcUrl?: string
  xmtpEnv?: string
  rollupId?: string
  network?: string
  home?: string
}

function firstEnv(...keys: string[]): string | undefined {
  for (const key of keys) {
    const value = process.env[key]
    if (value && value.length > 0) return value
  }
  return undefined
}

const DEFAULTS: Omit<
  ResolvedConfig,
  "l1RpcUrl" | "l1ChainId" | "oxideManifestUrl" | "oxideManifestVersion"
> = {
  // No local gateway exists post-decommission; resolution needs an explicit
  // DEPLOYED legacy gateway URL (registration is retired entirely).
  ensGatewayUrl: "",
  addressRegistryUrl: "http://localhost:8082",
  aztecNodeUrl: AZTEC_NODE_URL,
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

export function resolveConfig(overrides: ConfigOverrides = {}): ResolvedConfig {
  const envFromVar = process.env.XMTP_BOT_ENV
  const envCandidate = overrides.xmtpEnv ?? envFromVar ?? DEFAULTS.xmtpEnv
  const parsedEnv = xmtpEnvSchema.safeParse(envCandidate)
  if (!parsedEnv.success) {
    throw new Error(`Invalid XMTP env "${envCandidate}". Expected one of: ${XMTP_ENVS.join(", ")}`)
  }

  const networkCandidate = overrides.network ?? process.env.NETWORK ?? DEFAULTS.network
  const parsedNetwork = networkSchema.safeParse(networkCandidate)
  if (!parsedNetwork.success) {
    throw new Error(
      `Invalid network "${networkCandidate}". Expected one of: ${NETWORKS.join(", ")}`,
    )
  }

  const addressRegistryUrl =
    overrides.addressRegistryUrl ??
    firstEnv(
      "ADDRESS_REGISTRY_URL",
      "EXPO_PUBLIC_ADDRESS_REGISTRY_URL",
      "VITE_ADDRESS_REGISTRY_URL",
    ) ??
    DEFAULTS.addressRegistryUrl

  return {
    ensGatewayUrl:
      overrides.ensGatewayUrl ??
      firstEnv("ENS_GATEWAY_URL", "EXPO_PUBLIC_ENS_GATEWAY_URL", "VITE_ENS_GATEWAY_URL") ??
      DEFAULTS.ensGatewayUrl,
    addressRegistryUrl,
    l1RpcUrl:
      overrides.l1RpcUrl ??
      firstEnv("L1_RPC_URL", "VITE_L1_RPC_URL") ??
      (parsedNetwork.data === Network.SANDBOX
        ? "http://localhost:8545"
        : "https://ethereum-sepolia-rpc.publicnode.com"),
    l1ChainId: parsedNetwork.data === Network.SANDBOX ? 31337 : 11155111,
    oxideManifestUrl:
      firstEnv("OXIDE_MANIFEST_URL") ??
      `${addressRegistryUrl}/oxide/${parsedNetwork.data === Network.SANDBOX ? "sandbox" : "testnet"}.json`,
    oxideManifestVersion: firstEnv("OXIDE_MANIFEST_VERSION") ?? "v4",
    aztecNodeUrl:
      overrides.aztecNodeUrl ??
      firstEnv("AZTEC_NODE_URL", "EXPO_PUBLIC_AZTEC_NODE_URL", "VITE_AZTEC_NODE_URL") ??
      NETWORK_NODE_URLS[parsedNetwork.data],
    xmtpEnv: parsedEnv.data,
    rollupId: overrides.rollupId ?? process.env.ROLLUP_ID ?? DEFAULTS.rollupId,
    network: parsedNetwork.data,
    home: overrides.home ?? DEFAULTS.home,
  }
}
