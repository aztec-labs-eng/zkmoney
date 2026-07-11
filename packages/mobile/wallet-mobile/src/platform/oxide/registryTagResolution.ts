/**
 * Recipient-side forward tag resolution against the oxide Registry — the shared
 * wiring behind every send / add-contact / QR / incoming-transfer lookup after
 * the ens-gateway cutover. Resolves the a1 env tuple from the pinned manifest,
 * builds a viem L1 read client, and constructs front-core's `RegistryTagResolver`
 * with the live rollup version baked in, so the recipient-side call sites share
 * one construction path instead of each re-deriving it.
 */

import { type Address, type PublicClient, createPublicClient, http } from "viem"
import { extractOxideEnvTuple } from "@obsidion/core/oxide"
import {
  RegistryTagResolver,
  type RegistryTagResolution,
  type RegistryTagResolverConfig,
} from "@obsidion/front-core"

import { IS_SANDBOX, L1_RPC_URL, OXIDE_ENV_OVERRIDE } from "../../config"
import { TARGET_CHAIN } from "../../wallet/config"

async function buildResolver(): Promise<{
  resolver: RegistryTagResolver
  currentRollupVersion: bigint
}> {
  if (!OXIDE_ENV_OVERRIDE) {
    throw new Error("forward tag resolution requires the dev oxide env (EXPO_PUBLIC_OXIDE_ENV=dev)")
  }
  const manifestResponse = await fetch(OXIDE_ENV_OVERRIDE.manifestUrl)
  if (!manifestResponse.ok) {
    throw new Error(`forward tag resolution: oxide manifest HTTP ${manifestResponse.status}`)
  }
  const { tuple } = extractOxideEnvTuple(await manifestResponse.json(), OXIDE_ENV_OVERRIDE.version)
  if (!tuple.registry || !tuple.ensDomain) {
    throw new Error(
      "oxide manifest lacks the Registry surface (registry / ensDomain) — " +
        "forward tag resolution requires a dev.json-shaped deployment",
    )
  }
  // rollupVersion scopes the resolved record to the live rollup (a record on a
  // different rollup surfaces as staleRollup), so a missing/blank value must
  // fail hard rather than coerce to BigInt("") === 0n and mis-scope every read.
  if (!/^\d+$/.test(tuple.rollupVersion ?? "")) {
    throw new Error(
      `oxide manifest has a missing or non-numeric rollupVersion ("${tuple.rollupVersion}") — ` +
        "forward tag resolution needs it to scope the record to the rollup",
    )
  }

  const client = createPublicClient({
    chain: TARGET_CHAIN,
    transport: http(L1_RPC_URL),
  }) as PublicClient
  const resolver = new RegistryTagResolver({
    // front-core (and @oxide/l1-contracts beneath it) is typed against
    // @aztec/viem; the app uses plain viem. The two are runtime-identical but
    // nominally distinct to tsc, so bridge the client at the call boundary
    // (same seam as oxideRegistrationDeps / sipaDiscovery).
    client: client as unknown as RegistryTagResolverConfig["client"],
    registry: tuple.registry as Address,
    ensDomain: tuple.ensDomain,
    // Scopes the XMTP binding signature to the L1 chain the accounts live on —
    // the same chain the read client above targets, and the one U6 signs the
    // published envelope against.
    chainId: TARGET_CHAIN.id,
  })
  return { resolver, currentRollupVersion: BigInt(tuple.rollupVersion) }
}

/**
 * Resolve a bare tag to its Registry record, scoped to the live rollup. Throws
 * `TagValidationError` on invalid input and rethrows RPC/transport failures
 * (both propagate from `RegistryTagResolver.resolveTag`); a confirmed
 * unregistered name is `notFound`, a record on another rollup is `staleRollup`.
 */
export async function resolveTagViaRegistry(tag: string): Promise<RegistryTagResolution> {
  // v5 proving smoke (throwaway): no oxide Registry on the sandbox. Resolve any
  // typed tag to a stable address so the send UI can add/select a contact and
  // proceed; the transfer itself is overridden to send-to-self in usePaymentFlow.
  if (IS_SANDBOX) {
    return {
      status: "resolved",
      l2Address: "0x0d7321a5a523c59146ac8e14b9c42a2ea1144768f7d84e1d1bf8b687cd4736b0",
      rollupId: "",
      sipaStealthPublicKey: { x: 0n, y: 0n },
      xmtpAddress: null,
    }
  }
  const { resolver, currentRollupVersion } = await buildResolver()
  return resolver.resolveTag(tag, currentRollupVersion)
}

/**
 * Availability probe for onboarding: `true` when the name maps to any Registry
 * account (registered — including a record on a stale rollup), `false` when the
 * underlying `userByNameHash` read is the zero address (name free to claim).
 * Invalid input and transport failures propagate.
 */
export async function isTagRegisteredOnRegistry(tag: string): Promise<boolean> {
  const resolution = await resolveTagViaRegistry(tag)
  return resolution.status !== "notFound"
}
