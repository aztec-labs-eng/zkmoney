/**
 * A sign-in over a passkey's answer, which the host has already decoded and settled: which of its
 * master keys the anchors name, whether the Registry names the account it opens, and the tag that
 * account holds. It reads the chain and writes nothing. The host runs the ceremony, asks the passkey
 * again when its key needs settling, and commits the key the step names.
 */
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

/** What a sign-in reads the chain through. */
export interface SignInChain {
  /**
   * The account address a master key derives under the key set the account lists. It is asked more
   * than once for a key, and deriving builds the account's contract, so the host caches it:
   * `collectingDeriver` does.
   */
  deriveAddress(msk: Fr): Promise<string>
  /**
   * The address the host's own record of the passkey names a candidate by, when that record was
   * written under an older key set than the account lists; `deriveAddress` otherwise.
   */
  recordAddress?(msk: Fr): Promise<string>
  /** The anchors that may name a candidate, in trust order. */
  tiers: readonly AnchorTier[]
  /** What names an account on Ethereum. */
  identity: OxideIdentityDeps
  /** A key's address on each retired rollup a Registry record may name; see `resolveOxideIdentity`. */
  retiredAddress?(msk: Fr, address: string): L2AddressOn
  /** The domain every name registers under. */
  ensDomain: string
}

/**
 * A passkey's answer as the host decoded it, with its key settled: the master key each PRF slot
 * derives, and the names to try against the account's claim, first to last. front-core never reads
 * a WebAuthn answer itself.
 */
export interface SignInAnswer extends RecoveredCandidates {
  names: readonly (string | null | undefined)[]
}

/** The master key an anchor named, its PRF slot, and the address it derives. */
export interface AnchoredKey {
  msk: Fr
  slot: PrfSlot
  address: string
}

/** What a sign-in found, which decides the host's next step. Nothing is committed yet. */
export type SignInStep =
  /** The host's attempt ended while the anchors answered: the Registry was not read. */
  | { kind: "stopped" }
  /** No anchor named either candidate: nothing may be committed or written. */
  | { kind: "unknown" }
  /** An anchor named both candidates: nothing may be committed or written. */
  | { kind: "ambiguous" }
  /**
   * The Registry names an account for the key that its record doesn't confirm: the host may know
   * where the account moved, or refuses.
   */
  | { kind: "unverified"; key: AnchoredKey; accounts: readonly Address[] }
  /** No Registry record names the key's account: the host offers a name claim or a nameless entry. */
  | { kind: "unclaimed"; key: AnchoredKey }
  /**
   * The Registry names the key's account. `tag` is the first of the answer's names that hashes to
   * its claim; without one, the host asks the user for the name.
   */
  | { kind: "claimed"; key: AnchoredKey; identity: VerifiedOxideIdentity; tag?: string }

/**
 * Verifies a passkey's answer: the anchors pick its master key, the Registry is read for the
 * account that key opens, and the answer's names are matched against that account's claim. A host
 * record that no longer reproduces from the passkey throws `passkey.storedAddressMismatch`. An anchor
 * or a Registry read that cannot answer throws too, so an outage never reads as "not found".
 * `active` is the host's attempt, asked once the anchors answer.
 */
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

/** The bare form of the first of `names` that hashes to the claim's `nameHash`, if one does. */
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

/** `derive` computed once per key, and every address it produced, in derivation order. */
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
