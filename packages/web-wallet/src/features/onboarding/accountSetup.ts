/**
 * Lazy account setup: onboarding claims the tag but does NOT send the sponsored
 * setup tx. The first flow that submits a transaction calls `ensureAccountReady`
 * first, which replays the stored claim through ClaimFPC's
 * `subscribe_with_name_claim` — one sponsored tx that both initializes the
 * account contract and opens the fee subscription. Idempotent: an initialized
 * account (or no pending record) is a no-op.
 */
import type { ContractService, ObsidionAccount, ObsidionWallet } from "@obsidion/sdk"
import type { WebWalletConfig } from "../../config/env"
import { collectOnboardingKeys, connectFpc, type FpcStage } from "./oxideOnboarding"
import {
  clearPendingAccountSetup,
  hasPendingAccountSetup,
  loadPendingAccountSetup,
} from "./pendingSetup"

export type { FpcStage }

export interface AccountReadyDeps {
  wallet: ObsidionWallet
  account: ObsidionAccount
  contractService: ContractService
  config: WebWalletConfig
}

/** True when the deferred setup tx still has to run before the account can transact. */
export function accountSetupPending(): boolean {
  return hasPendingAccountSetup()
}

/**
 * Run the deferred sponsored setup if this account still needs it. Call at the
 * start of any user-initiated flow that will submit a transaction — the setup
 * requires a passkey assertion, so it must run on a user gesture.
 */
export async function ensureAccountReady(
  deps: AccountReadyDeps,
  onStage?: (stage: FpcStage) => void,
): Promise<void> {
  const pending = loadPendingAccountSetup()
  if (!pending) return
  if (pending.address !== deps.account.getAddress().toString()) {
    // Record from another account on this device — not ours to consume.
    return
  }
  if (await deps.account.getIsInitialized()) {
    // Initialized outside this rail (the SDK self-initializes on any first tx).
    // The single-use claim can no longer ride a setup batch; drop it.
    console.warn("[accountSetup] account already initialized — skipping ClaimFPC subscribe")
    clearPendingAccountSetup()
    return
  }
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
  clearPendingAccountSetup()
}
