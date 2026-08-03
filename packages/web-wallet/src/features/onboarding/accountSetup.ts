/**
 * Deferred account setup: onboarding claims the tag but sends no tx. The first
 * ClaimFPC-sponsored flow BATCHES the subscription (and, if the account is
 * still uninitialized, its setup call) into its own transaction — attach
 * `pendingSubscribeContext()` to the flow's `ClaimSponsorContext` and call
 * `markSubscribed()` once that tx lands. The sponsorFPC rail (contact send)
 * needs nothing here: the SDK entrypoint self-initializes in-tx, and the
 * subscription stays pending for the next ClaimFPC flow. Only the SIPA rail
 * runs `ensureAccountReady` as a standalone subscribe tx —
 * `broadcast_sipa_with_proof` consumes a SubscriptionNote and has no
 * inner-call batch to ride.
 */
import type {
  ClaimSubscribeContext,
  ContractService,
  ObsidionAccount,
  ObsidionWallet,
} from "@obsidion/sdk"
import type { WebWalletConfig } from "../../config/env"
import {
  buildClaimSubscribeWitness,
  collectOnboardingKeys,
  connectFpc,
  setupPubkeyHalves,
  type FpcStage,
} from "./oxideOnboarding"
import {
  clearPendingAccountSetup,
  hasPendingAccountSetup,
  loadPendingAccountSetup,
} from "./pendingSetup"

export type { FpcStage }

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

export interface AccountReadyDeps {
  wallet: ObsidionWallet
  account: ObsidionAccount
  contractService: ContractService
  config: WebWalletConfig
}

/**
 * SIPA rail only: run the deferred subscribe (+ setup when uninitialized) as its own
 * sponsored tx. Needs a passkey assertion, so call it on a user gesture.
 */
export async function ensureAccountReady(
  deps: AccountReadyDeps,
  onStage?: (stage: FpcStage) => void,
): Promise<void> {
  const pending = loadPendingAccountSetup()
  if (!pending || pending.address !== deps.account.getAddress().toString()) return
  const keys = await collectOnboardingKeys(deps.account)
  await connectFpc(
    {
      wallet: deps.wallet,
      handle: pending.handle,
      keys,
      claim: pending.claim,
      config: deps.config,
      contractService: deps.contractService,
    },
    onStage ?? (() => {}),
  )
  markSubscribed()
}
