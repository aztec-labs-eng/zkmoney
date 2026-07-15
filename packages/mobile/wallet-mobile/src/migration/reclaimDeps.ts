/**
 * Device wiring for the migration's SIPA recipient — the rollup-gated resolver of the
 * user's OWN v5 SIPA address, used as the exit's `resolveL1Recipient`. With straight-to-SIPA the
 * refunds deliver the value there directly and the normal deposit discovery→sweep→claim pipeline
 * lands it — no deposit-record seed, no transfer.
 *
 * All canonical-side: `resolveOwnSipaAddress` is a v5-band CCIP read gated on the account's
 * Registry record being on the canonical rollup. No v4 realm, no ambient-toolchain flip.
 */
import type { Address, Chain, PublicClient } from "viem"
import { extractOxideEnvTuple } from "@obsidion/core/oxide"
import type { OxideEnvTuple } from "@obsidion/core/types"
import { GENERATIONS } from "@obsidion/core/constants"
import { RegistryTagResolver } from "@obsidion/front-core"
import { resolveSipaAddress } from "@obsidion/sdk"

/** The exit's L1 recipient resolver — the refund is delivered here directly. */
export interface ReclaimViaSipaDeps {
  resolveOwnSipaAddress: () => Promise<string>
}

export interface ReclaimDepsPrimitives {
  /** The user's own tag (label of `<tag>.<ensDomain>`). */
  userTag: string
  /** The canonical oxide manifest URL + version (config's OXIDE_ENV_OVERRIDE). */
  manifestUrl: string
  manifestVersion: string
  /** CCIP-capable L1 read client for the resolve. */
  publicClient: PublicClient
  /** L1 chain (its id gates the Registry read). */
  chain: Chain
}

/**
 * The recipient gate (R3): a refund is only safe to send to the resolved SIPA address when the
 * account's Registry record is on the canonical rollup — otherwise the v5 relayer never sweeps it.
 * Pure branch over a `RegistryTagResolver.resolveTag` status so the fund-safety decision is
 * runnable-checkable without the resolver gateway.
 */
export function assertRecipientResolvable(
  status: "resolved" | "notFound" | "staleRollup",
  tag: string,
  canonicalVersion: number,
): void {
  if (status === "notFound") {
    throw new Error(
      `migration exit: tag "${tag}" is not registered on L1 — cannot resolve a SIPA recipient`,
    )
  }
  if (status === "staleRollup") {
    throw new Error(
      `migration exit: Registry record for "${tag}" is not on the canonical rollup (${canonicalVersion}) — ` +
        `run flip-registry / await the v5 self-heal before migrating`,
    )
  }
}

/** Load + validate the canonical oxide tuple (registry, ensDomain). */
async function loadCanonicalTuple(
  p: ReclaimDepsPrimitives,
): Promise<OxideEnvTuple & { registry: string; ensDomain: string }> {
  const manifest = await (await fetch(p.manifestUrl)).json()
  const { tuple } = extractOxideEnvTuple(manifest, p.manifestVersion)
  if (!tuple.registry || !tuple.ensDomain) {
    throw new Error("migration exit: canonical tuple missing registry/ensDomain")
  }
  return { ...tuple, registry: tuple.registry, ensDomain: tuple.ensDomain }
}

export function makeReclaimViaSipaDeps(p: ReclaimDepsPrimitives): ReclaimViaSipaDeps {
  return {
    async resolveOwnSipaAddress() {
      const tuple = await loadCanonicalTuple(p)
      const canonical = GENERATIONS.find((g) => g.status === "canonical")
      if (!canonical) throw new Error("migration exit: no canonical generation in GENERATIONS")
      // Gate: the account's Registry record must be on the canonical rollup, else a refund sent to
      // the resolved SIPA address would land on a generation the v5 relayer never sweeps.
      const resolver = new RegistryTagResolver({
        // App viem vs front-core's @aztec/viem fork — same duck type (see resolveSipaAddress below).
        client: p.publicClient as never,
        registry: tuple.registry as Address,
        ensDomain: tuple.ensDomain,
        chainId: p.chain.id,
      })
      const res = await resolver.resolveTag(p.userTag, BigInt(canonical.version))
      assertRecipientResolvable(res.status, p.userTag, canonical.version)
      const name = `${p.userTag}.${tuple.ensDomain}`
      return resolveSipaAddress(p.publicClient as never, tuple.registry as Address, name)
    },
  }
}
