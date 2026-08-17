import {
  fetchConfigProfile,
  resolveVersion,
  toContractServiceConfig,
  type ConfigProfile,
} from "@obsidion/config-service"
import type { ContractServiceConfig } from "@obsidion/core/types"
import { Network } from "@obsidion/sdk"
import { z } from "zod"

export const XMTP_ENVS = ["dev", "production", "local"] as const
export type XmtpEnv = (typeof XMTP_ENVS)[number]

export const NETWORKS = [Network.SANDBOX, Network.TESTNET] as const
export type SupportedNetwork = (typeof NETWORKS)[number]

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
  /** Addresses + class ids from the config profile. */
  snapshot: ContractServiceConfig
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

const DEFAULTS = {
  // Resolution needs an explicit DEPLOYED legacy gateway URL (registration is retired entirely).
  ensGatewayUrl: "",
  // Empty string signals "auto-detect from Aztec node at runtime" — the mobile app
  // and ens-gateway key l2_bindings on the L1 rollup address (hex), so the CLI
  // must use the same value or resolvers return 404.
  rollupId: "",
  home: defaultHome(),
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
 * the translator falls back to the version `current` names when its second argument is omitted,
 * which would take the scalars from an overridden version and the contract addresses from a
 * different one.
 */
async function resolveFromProfile(
  profileUrl: string,
  fetchImpl?: typeof fetch,
): Promise<ProfileLayer> {
  const expected = process.env.XMTP_BOT_CONFIG_EXPECTED_PROFILE_ID
  // With an expected id set, the leaf's advisory pin probe gates on it; without one, pointing the
  // CLI at a document by URL is itself the intent, so the caller vouches explicitly.
  const profile = await fetchConfigProfile(profileUrl, {
    fetchImpl,
    ...(expected ? { expectedProfileId: expected } : { oxideEntryPinCheck: true }),
  })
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
  if (!profileUrl) {
    throw new Error(
      "XMTP_BOT_CONFIG_PROFILE_URL is not set (or pass --config-profile-url) — the CLI boots " +
        "from a config profile and has no other address source.",
    )
  }
  const layer = await resolveFromProfile(profileUrl, overrides.fetchImpl)

  const envFromVar = process.env.XMTP_BOT_ENV
  const envCandidate = overrides.xmtpEnv ?? envFromVar ?? layer.xmtpEnv
  const parsedEnv = xmtpEnvSchema.safeParse(envCandidate)
  if (!parsedEnv.success) {
    throw new Error(`Invalid XMTP env "${envCandidate}". Expected one of: ${XMTP_ENVS.join(", ")}`)
  }

  // Explicitly set and disagreeing with the document is fatal; unset, the document's network
  // applies rather than a default the operator never chose.
  const explicitNetwork = overrides.network ?? process.env.NETWORK
  if (explicitNetwork && explicitNetwork !== layer.network) {
    throw new Error(
      `Profile is for network "${layer.network}" but "${explicitNetwork}" was requested`,
    )
  }
  const networkCandidate = explicitNetwork ?? layer.network
  const parsedNetwork = networkSchema.safeParse(networkCandidate)
  if (!parsedNetwork.success) {
    throw new Error(
      `Invalid network "${networkCandidate}". Expected one of: ${NETWORKS.join(", ")}`,
    )
  }

  // Which oxide deployment this is talking to is deployment IDENTITY, not a local endpoint: it
  // comes from the document and nothing overrides it. An env var that could move it would
  // recreate the split it exists to prevent, and would strand `expectedGitSha` — a pin only
  // describes the manifest it was published against. To point somewhere else on sandbox, edit
  // the sandbox profile; the document stays the single knob.
  const oxidePointer: EffectiveOxidePointer = {
    manifestUrl: layer.oxide.manifestUrl,
    version: layer.oxide.stack,
    expectedGitSha: layer.oxide.expectedGitSha,
  }

  return {
    ensGatewayUrl:
      overrides.ensGatewayUrl ??
      firstEnv("ENS_GATEWAY_URL", "EXPO_PUBLIC_ENS_GATEWAY_URL", "VITE_ENS_GATEWAY_URL") ??
      DEFAULTS.ensGatewayUrl,
    snapshot: layer.snapshot,
    oxidePointer,
    // An RPC endpoint is infrastructure, not identity — wanting your own key or a local anvil is
    // legitimate, so this one keeps its override.
    l1RpcUrl:
      overrides.l1RpcUrl ?? firstEnv("L1_RPC_URL", "VITE_L1_RPC_URL") ?? layer.l1RpcUrl,
    // Identity, like the oxide pointer: pinned to the network the profile declares.
    l1ChainId: layer.l1ChainId,
    aztecNodeUrl:
      overrides.aztecNodeUrl ??
      firstEnv("AZTEC_NODE_URL", "EXPO_PUBLIC_AZTEC_NODE_URL", "VITE_AZTEC_NODE_URL") ??
      layer.nodeUrl,
    xmtpEnv: parsedEnv.data,
    rollupId: overrides.rollupId ?? process.env.ROLLUP_ID ?? DEFAULTS.rollupId,
    network: parsedNetwork.data,
    home: overrides.home ?? DEFAULTS.home,
  }
}
