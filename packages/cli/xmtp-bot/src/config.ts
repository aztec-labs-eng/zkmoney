import {
  fetchConfigProfile,
  resolveVersion,
  toContractServiceConfig,
  type ConfigProfile,
} from "@obsidion/config-service"
import type { ContractServiceConfig } from "@obsidion/core/types"
import { Network, TESTNET_NODE_URL, AZTEC_NODE_URL } from "@obsidion/sdk"
import { z } from "zod"

export const XMTP_ENVS = ["dev", "production", "local"] as const
export type XmtpEnv = (typeof XMTP_ENVS)[number]

export const NETWORKS = [Network.SANDBOX, Network.TESTNET] as const
export type SupportedNetwork = (typeof NETWORKS)[number]

/**
 * Where contract addresses come from. Both arms are complete: registry mode has no snapshot and
 * profile mode does not fall back to a registry, so no consumer has to guess which is live.
 */
export type ContractSource =
  | { kind: "registry" }
  | { kind: "profile"; snapshot: ContractServiceConfig }

/**
 * The effective oxide manifest after precedence. Four things in this package read the manifest —
 * ContractService, the TEE signer, tag resolution and sandbox registration — and an override that
 * moved some but not others would leave the bot signing against a different enclave than it
 * resolves addresses from. Carried on the config so `makeResolveTag`'s callers inherit it.
 */
export interface EffectiveOxidePointer {
  manifestUrl: string
  version: string
  expectedGitSha?: string
}

export interface ResolvedConfig {
  ensGatewayUrl: string
  addressRegistryUrl: string
  contractSource: ContractSource
  oxidePointer: EffectiveOxidePointer
  aztecNodeUrl: string
  /** L1 RPC for Registry tag resolution (forward-resolves sender tags). */
  l1RpcUrl: string
  l1ChainId: number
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
  configProfileUrl?: string
  xmtpEnv?: string
  rollupId?: string
  network?: string
  home?: string
  /** Injectable for tests. */
  fetchImpl?: typeof fetch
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
  | "l1RpcUrl"
  | "l1ChainId"
  | "contractSource"
  | "oxidePointer"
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

/**
 * Fetch the profile and reduce it to the fields resolveConfig would otherwise default.
 *
 * `versionId` is resolved ONCE and handed to both the version lookup and the snapshot translator —
 * the translator falls back to the highest version when its second argument is omitted, which would
 * take the scalars from an overridden version and the contract addresses from a different one.
 */
async function resolveFromProfile(
  profileUrl: string,
  fetchImpl?: typeof fetch,
): Promise<ProfileLayer> {
  const profile = await fetchConfigProfile(profileUrl, { fetchImpl })
  const expected = process.env.XMTP_BOT_CONFIG_EXPECTED_PROFILE_ID
  if (expected && profile.profileId !== expected) {
    throw new Error(
      `Profile at ${profileUrl} identifies as "${profile.profileId}" but ` +
        `XMTP_BOT_CONFIG_EXPECTED_PROFILE_ID is "${expected}"`,
    )
  }

  const versionId = process.env.XMTP_BOT_CONFIG_VERSION
  const { version } = resolveVersion(profile, versionId)
  return {
    profile,
    network: profile.network,
    snapshot: toContractServiceConfig(profile, versionId),
    nodeUrl: version.nodeUrl,
    l1RpcUrl: version.l1RpcUrl,
    l1ChainId: profile.shared.l1ChainId,
    xmtpEnv: profile.shared.xmtpEnv,
    oxide: version.oxide,
  }
}

interface ProfileLayer {
  profile: ConfigProfile
  network: string
  snapshot: ContractServiceConfig
  nodeUrl: string
  l1RpcUrl: string
  l1ChainId: number
  xmtpEnv: string
  oxide: { manifestUrl: string; stack: string; expectedGitSha?: string }
}

export async function resolveConfig(overrides: ConfigOverrides = {}): Promise<ResolvedConfig> {
  const profileUrl = overrides.configProfileUrl ?? process.env.XMTP_BOT_CONFIG_PROFILE_URL
  const layer = profileUrl ? await resolveFromProfile(profileUrl, overrides.fetchImpl) : undefined

  const envFromVar = process.env.XMTP_BOT_ENV
  const envCandidate =
    overrides.xmtpEnv ?? envFromVar ?? layer?.xmtpEnv ?? DEFAULTS.xmtpEnv
  const parsedEnv = xmtpEnvSchema.safeParse(envCandidate)
  if (!parsedEnv.success) {
    throw new Error(`Invalid XMTP env "${envCandidate}". Expected one of: ${XMTP_ENVS.join(", ")}`)
  }

  // Network is captured as OPTIONAL first: it drives the registry-mode defaults below, so it cannot
  // be materialized before mode selection. Explicitly set and disagreeing with the document is
  // fatal; unset, profile mode adopts the document's rather than refusing it against a sandbox
  // default the operator never chose.
  const explicitNetwork = overrides.network ?? process.env.NETWORK
  if (layer && explicitNetwork && explicitNetwork !== layer.network) {
    throw new Error(
      `Profile is for network "${layer.network}" but "${explicitNetwork}" was requested`,
    )
  }
  const networkCandidate = explicitNetwork ?? layer?.network ?? DEFAULTS.network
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

  if (layer && overrides.addressRegistryUrl) {
    throw new Error(
      "--address-registry-url conflicts with a config profile: the profile supplies the addresses. " +
        "Drop one.",
    )
  }

  // Which oxide deployment this is talking to is deployment IDENTITY, not a local endpoint, so in
  // profile mode it comes from the document and nothing overrides it. An env var that could move it
  // would recreate the split it exists to prevent, and would strand `expectedGitSha` — a pin only
  // describes the manifest it was published against. To point somewhere else on sandbox, edit the
  // sandbox profile; the document stays the single knob.
  //
  // Registry mode has no document, so it keeps the env var and the derivation, and both retire with
  // it.
  const oxidePointer: EffectiveOxidePointer = layer
    ? {
        manifestUrl: layer.oxide.manifestUrl,
        version: layer.oxide.stack,
        expectedGitSha: layer.oxide.expectedGitSha,
      }
    : {
        manifestUrl:
          firstEnv("OXIDE_MANIFEST_URL") ??
          `${addressRegistryUrl}/oxide/${parsedNetwork.data === Network.SANDBOX ? "sandbox" : "testnet"}.json`,
        version: firstEnv("OXIDE_MANIFEST_VERSION") ?? "v4",
      }

  return {
    ensGatewayUrl:
      overrides.ensGatewayUrl ??
      firstEnv("ENS_GATEWAY_URL", "EXPO_PUBLIC_ENS_GATEWAY_URL", "VITE_ENS_GATEWAY_URL") ??
      DEFAULTS.ensGatewayUrl,
    addressRegistryUrl,
    contractSource: layer ? { kind: "profile", snapshot: layer.snapshot } : { kind: "registry" },
    oxidePointer,
    // An RPC endpoint is infrastructure, not identity — wanting your own key or a local anvil is
    // legitimate, so this one keeps its override.
    l1RpcUrl:
      overrides.l1RpcUrl ??
      firstEnv("L1_RPC_URL", "VITE_L1_RPC_URL") ??
      layer?.l1RpcUrl ??
      (parsedNetwork.data === Network.SANDBOX
        ? "http://localhost:8545"
        : "https://ethereum-sepolia-rpc.publicnode.com"),
    // Identity, like the oxide pointer: pinned to the network the profile declares.
    l1ChainId: layer?.l1ChainId ?? (parsedNetwork.data === Network.SANDBOX ? 31337 : 11155111),
    aztecNodeUrl:
      overrides.aztecNodeUrl ??
      firstEnv("AZTEC_NODE_URL", "EXPO_PUBLIC_AZTEC_NODE_URL", "VITE_AZTEC_NODE_URL") ??
      layer?.nodeUrl ??
      NETWORK_NODE_URLS[parsedNetwork.data],
    xmtpEnv: parsedEnv.data,
    rollupId: overrides.rollupId ?? process.env.ROLLUP_ID ?? DEFAULTS.rollupId,
    network: parsedNetwork.data,
    home: overrides.home ?? DEFAULTS.home,
  }
}
