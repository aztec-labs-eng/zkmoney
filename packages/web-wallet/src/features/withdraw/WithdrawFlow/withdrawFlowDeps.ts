import {
  recordBurnDuration,
  upsertSavedL1WalletContact,
  type AddressScreener,
  type ReadonlyStore,
  type WithdrawalRecord,
  type WithdrawFlowDeps,
  type WithdrawPlan,
  type WithdrawStage,
  type WithdrawState,
} from "@obsidion/front-core"
import { showReportableError } from "../../../errors/errorModal"
import { amountBucket, failureCode, fireEvent, lapTimer } from "../../../lib/analytics"
import { ETHERFI_PROVIDER } from "../../../session/savedL1Wallets"
import type { Session } from "../../../session/session"
import { submitBridgeOut } from "../bridgeOut"
import { ETHERFI_CONTACT_NAME, saveEtherfiAddress } from "../etherfi"
import { submitFreshAddressWithdrawal } from "../freshAddressGateway"
import { submitSponsoredWithdrawal, type WithdrawDeps } from "../withdrawGateway"

/** The gateway a plan's route takes. */
export function sendPlan(session: Session) {
  return (
    plan: WithdrawPlan,
    screener: AddressScreener,
    onStage: (stage: WithdrawStage) => void,
  ): Promise<WithdrawalRecord> => {
    const deps: WithdrawDeps = { screener, session }
    const { route } = plan
    const recipient = { recipient: plan.recipient, recipientAlias: plan.name }
    if (route.kind === "bridge")
      return submitBridgeOut(
        deps,
        { ...route.choice, ...recipient, amountAtomic: plan.burnAtomic, proverTip: plan.proverTip },
        onStage,
      )
    if (plan.fresh)
      return submitFreshAddressWithdrawal(
        deps,
        {
          ...recipient,
          amountAtomic: plan.amountAtomic,
          burnAtomic: plan.burnAtomic,
          gasAtomic: plan.gasAtomic,
          fundsAsset: plan.coin,
          quote: route.quote,
        },
        onStage,
      )
    return submitSponsoredWithdrawal(
      deps,
      plan.recipient,
      plan.burnAtomic,
      onStage,
      plan.name,
      plan.coin,
      route.kind === "swap" ? route.quote : undefined,
      plan.proverTip,
    )
  }
}

/** The flow's services from the session it runs in. */
export function withdrawFlowDeps(
  session: Session,
  initial: WithdrawState,
  signing?: ReadonlyStore<boolean>,
): WithdrawFlowDeps {
  const { contacts, page } = session
  return {
    initial,
    signing,
    send: sendPlan(session),
    auth: session.auth,
    saveRecipient: contacts
      ? (plan, etherfi) =>
          upsertSavedL1WalletContact(contacts, {
            address: plan.recipient,
            name: etherfi ? plan.name ?? ETHERFI_CONTACT_NAME : plan.name,
            provider: etherfi ? ETHERFI_PROVIDER : undefined,
          })
      : undefined,
    saveEtherfi: contacts
      ? (address, previous) => saveEtherfiAddress(contacts, address, previous)
      : undefined,
    recordBurn: (ms) => recordBurnDuration(session.burnDurations, ms),
    l1Wallet: page.l1Wallet,
    bridgeOutQuote: page.bridgeOutQuote,
    swapQuote: page.swapQuote,
    stopwatch: lapTimer,
    analytics: {
      confirmed: () => fireEvent("withdraw_confirmed"),
      submitted: (record, durationMs) =>
        fireEvent("withdraw_submitted", {
          duration_ms: durationMs,
          amount_bucket: amountBucket(BigInt(record.rawAmount ?? 0), record.tokenDecimals),
        }),
      failed: (context, e) => fireEvent("action_failed", { action: context, code: failureCode(e) }),
    },
    reportError: showReportableError,
  }
}
