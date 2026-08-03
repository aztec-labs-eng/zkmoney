/**
 * Deferred account setup: onboarding claims the tag but sends no tx. The first
 * ClaimFPC-sponsored flow BATCHES the subscription (and, if the account is
 * still uninitialized, its setup call) into its own transaction — attach
 * `pendingSubscribeContext()` to the flow's `ClaimSponsorContext` and call
 * `markSubscribed()` once that tx lands. Every sponsored rail does this,
 * including SIPA: the deposit broadcast is a batched call, so it carries the
 * subscription like a paylink or a withdrawal does. The sponsorFPC rail
 * (contact send) needs nothing here: the SDK entrypoint self-initializes
 * in-tx, and the subscription stays pending for the next ClaimFPC flow.
 */
import type { ClaimSubscribeContext, ObsidionAccount } from "@obsidion/sdk"
import type { WebWalletConfig } from "../../config/env"
import {
  buildClaimSubscribeWitness,
  collectOnboardingKeys,
  setupPubkeyHalves,
} from "./oxideOnboarding"
import {
  clearPendingAccountSetup,
  hasPendingAccountSetup,
  loadPendingAccountSetup,
} from "./pendingSetup"

/** True while the deferred ClaimFPC subscription hasn't ridden a transaction yet. */
export function accountSetupPending(): boolean {
  return hasPendingAccountSetup()
}

/** Call after a subscribe-carrying tx lands — the claim artifacts are single-use. */
export function markSubscribed(): void {
  clearPendingAccountSetup()
}

/**
 * The subscribe context for this account's first sponsored tx, or undefined when
 * nothing is pending. Requires the unlocked wallet (one witness derivation, no
 * extra signature — the flow's own assertion covers the batch).
 */
export async function pendingSubscribeContext(deps: {
  account: ObsidionAccount
  config: WebWalletConfig
}): Promise<ClaimSubscribeContext | undefined> {
  const pending = loadPendingAccountSetup()
  if (!pending || pending.address !== deps.account.getAddress().toString()) return undefined
  const keys = await collectOnboardingKeys(deps.account)
  const claim = await buildClaimSubscribeWitness(pending.handle, keys, pending.claim, deps.config)
  // An account initialized outside this rail (e.g. a sponsorFPC send self-initialized it)
  // subscribes without the setup call.
  if (await deps.account.getIsInitialized()) return { claim }
  return { claim, setupPubkey: setupPubkeyHalves(keys.pubkeyHex) }
}
