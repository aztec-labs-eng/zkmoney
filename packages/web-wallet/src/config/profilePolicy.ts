/**
 * The web wallet's own rules for a resolved profile, kept pure and Node-safe: the boot path applies
 * them, and the build plugin applies the same ones before baking a snapshot, so a document the
 * wallet would refuse at boot cannot be baked. Nothing here may import browser or sdk code.
 */

import {
  assertProfileUrlShape,
  ohttpKeyConfigBytes,
  type ConfigOhttpBlock,
  type ConfigVersion,
  type OhttpPin,
  type ResolvedWalletProfile,
} from "@obsidion/config-client"
import { Network } from "@obsidion/core/constants"
import { WalletError } from "@obsidion/core/errors"
import type { OxideEnvProfile } from "@obsidion/core/types"

const NETWORKS: Record<string, Network> = {
  sandbox: Network.SANDBOX,
  testnet: Network.TESTNET,
  mainnet: Network.MAINNET,
}

/** Fail fast on unknown values — a typo'd network must never fall through to a default. */
export function parseNetwork(raw: string | undefined): Network {
  const key = raw ?? "sandbox"
  const network = NETWORKS[key]
  if (network === undefined) {
    throw new WalletError(
      "config.invalid",
      `Unknown VITE_NETWORK "${key}" (expected sandbox|testnet|mainnet)`,
    )
  }
  return network
}

/**
 * A profile URL set outside the build (the desktop launcher's setting) must have the shape artifact
 * addresses derive from. Sandbox profiles are flat files and skip the rule.
 */
export function assertHostProfileUrl(url: string, network: Network): void {
  if (network === Network.SANDBOX) return
  try {
    assertProfileUrlShape(url)
  } catch (error) {
    throw new WalletError(
      "config.invalid",
      `The configuration URL set in zk.money Desktop is refused: ${(error as Error).message}`,
    )
  }
}

type PolicyInput = Pick<ResolvedWalletProfile, "profile" | "versionId" | "snapshot">

const EPHEMERAL_MANIFEST = /\/(dev|sandbox)(\.v\d+)?\.json([?#]|$)/

/**
 * The version's oxide pointer, held to the release-guard invariants: present,
 * no dev/sandbox manifest on a durable network, a pinned mainnet cut. Returns a copy of the
 * pointer so callers seed one object.
 */
export function assertProfilePolicy(boot: PolicyInput, network: Network): OxideEnvProfile {
  const { profileId } = boot.profile
  // No pointer means no token, portal or tag resolution — refuse rather than boot without one.
  const oxide = boot.snapshot.oxide
  if (!oxide) {
    throw new WalletError(
      "config.invalid",
      `profile "${profileId}" version "${boot.versionId}" has no oxide pointer`,
    )
  }
  if (network === Network.MAINNET && !oxide.expectedGitSha) {
    throw new WalletError(
      "config.invalid",
      `profile "${profileId}" resolves a mainnet oxide pointer with no expectedGitSha` +
        " — the manifest gate would degrade to schema-only and accept a different deploy cut.",
    )
  }
  if (network !== Network.SANDBOX && EPHEMERAL_MANIFEST.test(oxide.manifestUrl)) {
    throw new WalletError(
      "config.invalid",
      `profile "${profileId}" resolves the oxide manifest to ${oxide.manifestUrl} — ` +
        "a dev or local manifest must not serve a durable network.",
    )
  }
  return { ...oxide }
}

/**
 * The API keys the OHTTP gateway injects. A pinned build must not set them: every `VITE_` value
 * ships in the bundle, and the gateway is what keeps them out of it.
 */
export const GATEWAY_INJECTED_KEYS = ["VITE_NODE_API_KEY", "VITE_PREDICATE_API_KEY"] as const

/** `env` with the gateway-injected keys unset, as a pinned build reads it. */
export function withoutGatewayKeys(
  env: Record<string, string | undefined>,
): Record<string, string | undefined> {
  const keyless = { ...env }
  for (const key of GATEWAY_INJECTED_KEYS) delete keyless[key]
  return keyless
}

/** The relay and gateway the page's OHTTP fetch uses. */
export interface OhttpRoute {
  relayUrl: string
  gatewayOrigin: string
  keyConfigs: Uint8Array
  relayName: string
  /** The relay is one we run, so we can see the client's IP. */
  degraded: boolean
}

/**
 * The build's pin on its independent relay, or on the stand-in the live document picks by name,
 * which is `degraded`. Only the pick is read from the live document. Without a pin the page goes
 * direct.
 */
export function resolveOhttpRoute(
  pin: OhttpPin | undefined,
  live: ConfigOhttpBlock | undefined,
  conflict: (why: string) => void,
): OhttpRoute | undefined {
  if (!pin) return undefined
  const primary = pin.relays.find((r) => r.independent)
  if (!primary) throw new WalletError("invariant", "the OHTTP pin has no independent relay")
  if (live && live.gatewayOrigin !== pin.gatewayOrigin) {
    conflict(`names the OHTTP gateway ${live.gatewayOrigin}; this build pins ${pin.gatewayOrigin}`)
  }
  for (const relay of live?.relays ?? []) {
    const pinned = pin.relays.find((r) => r.name === relay.name)
    if (pinned && (pinned.url !== relay.url || pinned.independent !== relay.independent)) {
      conflict(`defines the OHTTP relay "${relay.name}" otherwise than this build's pin`)
    }
  }
  let relay = primary
  if (live?.relay && live.relay !== primary.name) {
    const standIn = pin.relays.find((r) => r.name === live.relay && !r.independent)
    if (standIn) relay = standIn
    else conflict(`picks the OHTTP relay "${live.relay}", which is not a stand-in of this build`)
  }
  return {
    relayUrl: relay.url,
    gatewayOrigin: pin.gatewayOrigin,
    keyConfigs: ohttpKeyConfigBytes(pin),
    relayName: relay.name,
    degraded: !relay.independent,
  }
}

/** The profile's URLs for the targets a pinned build reaches over OHTTP. */
export type OhttpTargetUrls = Pick<ConfigVersion, "nodeUrl" | "l1RpcUrl" | "accountServiceUrl">

/**
 * A pinned build's OHTTP targets, from its baked profile. The live document is fetched direct, so
 * a URL it served one user could tag that user in every request the gateway sees.
 */
export function pinOhttpTargets(
  baked: OhttpTargetUrls,
  live: OhttpTargetUrls,
  conflict: (why: string) => void,
): OhttpTargetUrls {
  const pinned = {
    nodeUrl: baked.nodeUrl,
    l1RpcUrl: baked.l1RpcUrl,
    accountServiceUrl: baked.accountServiceUrl,
  }
  for (const key of Object.keys(pinned) as (keyof OhttpTargetUrls)[]) {
    if (live[key] !== pinned[key]) {
      conflict(`serves ${key} ${live[key]}; this build pins ${pinned[key]}`)
    }
  }
  return pinned
}
