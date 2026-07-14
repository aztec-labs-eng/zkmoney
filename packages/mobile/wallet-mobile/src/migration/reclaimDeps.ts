/**
 * Device wiring for the SIPA reclaim leg (plan U5) — assembles the `ReclaimViaSipaDeps` from
 * the canonical (v5) band's resolver and the deposit store. With straight-to-SIPA the reclaim
 * leg no longer transfers value, so this is two collaborators: a rollup-gated SIPA resolver
 * (also the exit's `resolveL1Recipient`) and a best-effort deposit-record seed.
 *
 * All canonical-side: `resolveOwnSipaAddress` is a v5-band CCIP read gated on the account's
 * Registry record being on the canonical rollup; the store is front-core. No v4 realm, no
 * ambient-toolchain flip.
 */
import { formatUnits, type Address, type Chain, type Hex, type PublicClient } from "viem"
import { privateKeyToAccount } from "viem/accounts"
import { extractOxideEnvTuple } from "@obsidion/core/oxide"
import type { OxideEnvTuple } from "@obsidion/core/types"
import { GENERATIONS } from "@obsidion/core/constants"
import { RegistryTagResolver, SIPADepositStore } from "@obsidion/front-core"
import { resolveSipaAddress } from "@obsidion/sdk"
import { deriveStealthKey } from "../platform/oxide/oxideAccountKeys"

/** Store marker labelling the migration's reclaim deposit (its display name / feed identity). */
const RECLAIM_WALLET_MARKER = "Migration reclaim"

/**
 * The two reclaim collaborators after straight-to-SIPA: a rollup-gated SIPA resolver (also the
 * exit's `resolveL1Recipient` — the refund is delivered here directly) and a best-effort deposit
 * -record seed. The reclaim leg no longer moves value, so there is no transfer/reconcile pair.
 */
export interface ReclaimViaSipaDeps {
  resolveOwnSipaAddress: () => Promise<string>
  seedDepositRecord: (sipaAddress: string, amount: string) => Promise<void>
}

export interface ReclaimDepsPrimitives {
  /** The user's own tag (label of `<tag>.<ensDomain>`). */
  userTag: string
  /** The v5 account address (string) — the deposit recipient and the reconcile marker. */
  v5Account: string
  /** The account master secret (Fr), used to derive the stealth EOA. */
  getSecretKey: () => Promise<{ toString(): string } | undefined>
  /** The canonical oxide manifest URL + version (config's OXIDE_ENV_OVERRIDE). */
  manifestUrl: string
  manifestVersion: string
  /** CCIP-capable L1 read client for the resolve. */
  publicClient: PublicClient
  /** L1 chain + RPC for the stealth-EOA write client. */
  chain: Chain
  l1RpcUrl: string
  /** Display decimals for the shared token (6, USDC). */
  tokenDecimals: number
  /** The deposit store singleton. */
  store: SIPADepositStore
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

/** Load + validate the canonical oxide tuple (registry, ensDomain, token). */
async function loadCanonicalTuple(p: ReclaimDepsPrimitives): Promise<OxideEnvTuple> {
  const manifest = await (await fetch(p.manifestUrl)).json()
  const { tuple } = extractOxideEnvTuple(manifest, p.manifestVersion)
  if (!tuple.registry || !tuple.ensDomain || !tuple.token) {
    throw new Error("v5 reclaim: canonical tuple missing registry/ensDomain/token")
  }
  return tuple
}

/** The stealth EOA address (the refund's L1 write signer), derived from the master secret. */
async function stealthEoaAddress(p: ReclaimDepsPrimitives): Promise<Address> {
  const secret = await p.getSecretKey()
  if (!secret) throw new Error("v5 reclaim: master secret unavailable")
  const key = `0x${deriveStealthKey(secret).scalar.toString(16).padStart(64, "0")}` as Hex
  return privateKeyToAccount(key).address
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
        client: p.publicClient,
        registry: tuple.registry as Address,
        ensDomain: tuple.ensDomain,
        chainId: p.chain.id,
      })
      const res = await resolver.resolveTag(p.userTag, BigInt(canonical.version))
      assertRecipientResolvable(res.status, p.userTag, canonical.version)
      const name = `${p.userTag}.${tuple.ensDomain}`
      return resolveSipaAddress(p.publicClient as never, tuple.registry as Address, name)
    },

    async seedDepositRecord(sipaAddress, amount) {
      const sender = await stealthEoaAddress(p)
      const tuple = await loadCanonicalTuple(p)
      await p.store.upsert(
        sipaAddress as Address,
        { phase: "broadcast", walletName: RECLAIM_WALLET_MARKER, walletAddress: sender },
        {
          recipientL2Address: p.v5Account,
          // The resolver holds the message_secret until broadcast; discovery fills it in.
          messageSecret: "",
          recipientHash: "",
          recoveryAddress: "",
          l1ChainId: p.chain.id,
          amount: formatUnits(BigInt(amount), p.tokenDecimals),
          tokenSymbol: "USDC",
          startTime: Date.now(),
          resolvedName: `${p.userTag}.${tuple.ensDomain}`,
          tokenAddress: tuple.token as Address,
        },
      )
    },
  }
}
