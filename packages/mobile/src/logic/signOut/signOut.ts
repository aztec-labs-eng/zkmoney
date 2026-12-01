import type { EngineFailure, EngineReply } from "@obsidion/mobile-engine/protocol"
import type { RememberedAccount, WalletAccount } from "../engineClient/engineClient.ts"
import { shownAmount } from "../pay/pay.ts"
import type { EnginePayment, PaymentAbout } from "../payment/payment.ts"

/** Where a sign-out stands. */
export interface SignOut {
  /**
   * The account is on its way out. The page reloads after it answers, and its last state shows
   * the account until the new page posts one.
   */
  leaving: boolean
  /** The page has not answered yet: it deletes the account's data, then reloads. */
  deleting?: true
  /** The page could not be asked, so the account stays signed in. */
  failure?: EngineFailure
  /** The page signed the account out and could not delete its data. */
  dataStayed?: EngineFailure
}

export const SIGNED_IN: SignOut = { leaving: false }

export function afterSignOut(reply: EngineReply<"signOut">): SignOut {
  if (reply.ok) return { leaving: true }
  // The app's own answer for a page it could not reach. The page never gives this code here.
  if (reply.failure.code === "wallet.notReady") return { leaving: false, failure: reply.failure }
  return { leaving: true, dataStayed: reply.failure }
}

/**
 * The payment a log out would stop, which Log out names and waits for: a send, a withdrawal or a
 * paylink the page still prepares, proves or sends. Once the node has it, it goes on without the
 * app. A payment the person queued behind it waits on its own sheet, which the menu can't reach.
 */
export function stoppedByLogOut(payment: EnginePayment | undefined): PaymentAbout | undefined {
  if (!payment || payment.kind === "claimPaylink") return undefined
  if (payment.step === "sent" || payment.step === "settled" || payment.step === "failed")
    return undefined
  return {
    amount: shownAmount(payment.amount),
    ...(payment.tag && { tag: payment.tag }),
    ...(payment.address && { address: payment.address }),
  }
}

/**
 * The passkey of the account a log out loses, which the phone then forgets: an account whose @tag
 * never registered, so its passkey can't log back in once the page deletes its data.
 */
export function lostByLogOut(
  account: Pick<WalletAccount, "tag" | "unregistered"> | undefined,
  remembered: readonly Pick<RememberedAccount, "tag" | "credentialId">[],
): string | undefined {
  if (!account?.unregistered || !account.tag) return undefined
  return remembered.find(({ tag }) => tag === account.tag)?.credentialId
}
