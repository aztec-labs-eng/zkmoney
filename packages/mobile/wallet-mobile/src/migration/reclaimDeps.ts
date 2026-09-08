/**
 * Device wiring for the migration's SIPA recipient — the rollup-gated resolver of the
 * user's OWN v5 SIPA address, used as the exit's `resolveL1Recipient`. With straight-to-SIPA the
 * refunds deliver the value there directly and the normal deposit discovery→sweep→claim pipeline
 * lands it — no deposit-record seed, no transfer.
 *
 * The exit is the first canonical-side act of a migrating account, so its Registry record still
 * names the v4 generation here. `resolveOwnSipaAddress` self-heals it in place (the injected
 * `selfHealRecord` — the r1-signed `updateL2Address`) BEFORE gating: the SIPA the gateway
 * derives is cryptographically bound to the record's `l2Address` (recipientHash), so a record
 * naming anything but THIS wallet's v5 account yields a refund the app can never discover or
 * claim. Heal → re-read → fail closed on any remaining mismatch.
 *
 * All canonical-side: a v5-band CCIP read. No v4 realm, no ambient-toolchain flip.
 */
import type { Address, Chain, PublicClient } from "viem"
import type { Network } from "@obsidion/core/constants"
import { extractPinnedOxideEnvTuple, pinnedEntryPolicy } from "@obsidion/core/oxide"
import type { OxideEnvTuple } from "@obsidion/core/types"
import { GENERATIONS } from "@obsidion/core/constants"
import { RegistryTagResolver, type RegistryTagResolution } from "@obsidion/front-core"
import { resolveSipaAddress } from "@obsidion/sdk"
import { logger } from "@/utils/logger"

/** The exit's L1 recipient resolver — the refund is delivered here directly. */
export interface ReclaimViaSipaDeps {
  resolveOwnSipaAddress: () => Promise<string>
}

export interface ReclaimDepsPrimitives {
  /** The user's own tag (label of `<tag>.<ensDomain>`). */
  userTag: string
  /** The v5 account the app discovers/claims SIPA deposits with — the record must name it. */
  v5Account: string
  /** The canonical oxide manifest URL + portal (config's `getOxideEnvProfile()`). */
  manifestUrl: string
  portal: string
  network: Network
  expectedGitSha?: string
  /** CCIP-capable L1 read client for the resolve. */
  publicClient: PublicClient
  /** L1 chain (its id gates the Registry read). */
  chain: Chain
  /**
   * Re-point the Registry record at this wallet (l2Address → v5 account, rollupVersion →
   * canonical). Absent, or a no-op (test accounts / no passkey) → the gate stays fail-closed
   * with the flip-registry remedy.
   */
  selfHealRecord?: () => Promise<void>
}

/**
 * The recipient gate: a refund is only safe to send to the resolved SIPA address when the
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

/**
 * True when the record must be re-pointed before the exit may resolve a recipient: wrong rollup,
 * or an `l2Address` that isn't this wallet's v5 account (the SIPA binds to it — a mismatched
 * record routes the refund to an identity this app cannot discover or claim). `notFound` is not
 * healable — `updateL2Address` needs an existing signup.
 */
export function recordNeedsHeal(res: RegistryTagResolution, v5Account: string): boolean {
  if (res.status === "staleRollup") return true
  return res.status === "resolved" && res.l2Address.toLowerCase() !== v5Account.toLowerCase()
}

/** Fail closed when the (canonical-rollup) record names some other wallet's L2 address. */
export function assertRecipientIsSelf(
  recordL2Address: string,
  v5Account: string,
  tag: string,
): void {
  if (recordL2Address.toLowerCase() !== v5Account.toLowerCase()) {
    throw new Error(
      `migration exit: Registry record for "${tag}" names L2 address ${recordL2Address}, but this ` +
        `wallet is ${v5Account} — a refund sent to its SIPA could never be discovered or claimed ` +
        `here. Re-point the record (self-heal / flip-registry) before migrating`,
    )
  }
}

/** Load + validate the canonical oxide tuple (both registries, ensDomain). */
async function loadCanonicalTuple(
  p: ReclaimDepsPrimitives,
): Promise<
  OxideEnvTuple & { registry: string; accountMetadataRegistry: string; ensDomain: string }
> {
  const manifest = await (await fetch(p.manifestUrl)).json()
  const { tuple } = extractPinnedOxideEnvTuple(manifest, { portal: p.portal }, pinnedEntryPolicy(p))
  const { registry, accountMetadataRegistry, ensDomain } = tuple
  if (!registry || !accountMetadataRegistry || !ensDomain) {
    throw new Error(
      "migration exit: canonical tuple missing registry/accountMetadataRegistry/ensDomain",
    )
  }
  return { ...tuple, registry, accountMetadataRegistry, ensDomain }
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
        accountMetadataRegistry: tuple.accountMetadataRegistry as Address,
        ensDomain: tuple.ensDomain,
        chainId: p.chain.id,
      })
      let res = await resolver.resolveTag(p.userTag, BigInt(canonical.version))
      // Pre-exit self-heal: a migrating account's record still names the v4 generation (or a
      // prior loop's account) — re-point it, then re-read. A no-op heal falls through to the
      // fail-closed asserts.
      if (recordNeedsHeal(res, p.v5Account) && p.selfHealRecord) {
        logger.log(
          `[MigrationExit] Registry record for "${p.userTag}" is stale — re-pointing to this wallet…`,
        )
        await p.selfHealRecord()
        res = await resolver.resolveTag(p.userTag, BigInt(canonical.version))
      }
      assertRecipientResolvable(res.status, p.userTag, canonical.version)
      if (res.status === "resolved") assertRecipientIsSelf(res.l2Address, p.v5Account, p.userTag)
      const name = `${p.userTag}.${tuple.ensDomain}`
      return resolveSipaAddress(p.publicClient as never, tuple.sipaResolver as Address, name)
    },
  }
}
