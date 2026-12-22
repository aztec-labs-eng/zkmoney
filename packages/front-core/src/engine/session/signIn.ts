import type { Fr } from "@aztec-labs/aztec.js/fields"
import type { PrfSlot } from "@obsidion/core/types"
import type { Address, Hex } from "viem"
import {
  resolveRecoveredMsk,
  type AnchorTier,
  type RecoveredCandidates,
} from "../../core/services/resolveRecoveredMsk"
import { matchWireNameHash } from "../../core/services/wireDomain"
import { deriveBootstrapKey } from "../../oxide/oxideAccountKeys"
import {
  requireVerifiedIdentity,
  resolveOxideIdentity,
  type L2AddressOn,
  type OxideIdentityDeps,
  type VerifiedOxideIdentity,
} from "../../oxide/oxideIdentityGeneration"

export interface SignInChain {
  deriveAddress(msk: Fr): Promise<string>
  recordAddress?(msk: Fr): Promise<string>
  tiers: readonly AnchorTier[]
  identity: OxideIdentityDeps
  retiredAddress?(msk: Fr, address: string): L2AddressOn
  ensDomain: string
}

export interface SignInAnswer extends RecoveredCandidates {
  names: readonly (string | null | undefined)[]
}

export interface AnchoredKey {
  msk: Fr
  slot: PrfSlot
  address: string
}

export type SignInStep =
  | { kind: "stopped" }
  | { kind: "unknown" }
  | { kind: "ambiguous" }
  | { kind: "unverified"; key: AnchoredKey; accounts: readonly Address[] }
  | { kind: "unclaimed"; key: AnchoredKey }
  | { kind: "claimed"; key: AnchoredKey; identity: VerifiedOxideIdentity; tag?: string }

export async function signIn(
  chain: SignInChain,
  answer: SignInAnswer,
  active?: () => boolean,
): Promise<SignInStep> {
  const resolved = await resolveRecoveredMsk(
    answer,
    chain.recordAddress ?? chain.deriveAddress,
    chain.tiers,
  )
  if (active?.() === false) return { kind: "stopped" }
  if (resolved.kind === "unknown") return { kind: "unknown" }
  if (resolved.kind === "ambiguous") return { kind: "ambiguous" }
  const { msk, slot } = resolved
  const address = await chain.deriveAddress(msk)
  const key = { msk, slot, address }
  const outcome = await resolveOxideIdentity(
    chain.identity,
    deriveBootstrapKey(msk).address,
    address,
    chain.retiredAddress?.(msk, address),
  )
  if (outcome.kind === "unverified") return { kind: "unverified", key, accounts: outcome.accounts }
  const identity = requireVerifiedIdentity(outcome)
  if (!identity) return { kind: "unclaimed", key }
  const tag = claimedTag(answer.names, chain.ensDomain, identity.nameHash)
  return { kind: "claimed", key, identity, ...(tag ? { tag } : {}) }
}

export function claimedTag(
  names: readonly (string | null | undefined)[],
  ensDomain: string,
  nameHash: Hex,
): string | undefined {
  for (const name of names) {
    const tag = matchWireNameHash(name, ensDomain, nameHash)
    if (tag) return tag
  }
  return undefined
}

export function collectingDeriver(derive: (msk: Fr) => Promise<string>) {
  const derived = new Map<string, Promise<string>>()
  const addresses: string[] = []
  return {
    addresses,
    derive: (msk: Fr) => {
      const key = msk.toString()
      let pending = derived.get(key)
      if (!pending) {
        pending = derive(msk).then((address) => {
          addresses.push(address)
          return address
        })
        derived.set(key, pending)
      }
      return pending
    },
  }
}
