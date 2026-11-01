import type { ErrorCode } from "@obsidion/front-core"
import { PAYLINK_TICKET_REFUSED_MESSAGE } from "../features/registration/registrationTerms"

export default {
  "account.unlockFailed": "Authentication failed. Tap retry to unlock your account.",
  "account.creationCancelled": "Security-key wallet creation was cancelled",
  "account.replaceUnconfirmed":
    "This device already has a wallet. Recovering a different security key here would replace it — " +
    "confirm 'replace this device's wallet' to proceed.",
  "account.locked": "the wallet is locked",
  "account.noPasskeyCredential":
    "no passkey credential id for the current account — cannot install the r1 key on registration",
  "tx.overGasLimit": "This transaction exceeds the network's gas limit and cannot be submitted.",
  "wallet.notReady": "The wallet is still starting. Try again in a moment.",
  "wallet.missing": "wallet not found",
  "onboarding.signupUnsaved":
    "This signup's account was not saved. Reopen the payment link to continue.",
  "onboarding.linkMissing": "Open your payment link again to continue signup.",
  "registration.ticketRefused": PAYLINK_TICKET_REFUSED_MESSAGE,
  // Proposed copy, pending review.
  "registration.replaceWaiting":
    "The original address is still being published. Try again in a few minutes.",
  "contact.unavailable": "Contact or wallet identity unavailable",
  "contact.unregistered": "@{tag} is no longer registered",
  "contact.requestMismatch": "@{tag} no longer matches this payment request — payment cancelled",
  "contact.cannotReceive": "This contact can't receive requests yet",
  "request.undelivered": "Request delivery failed: {reason}",
  "messaging.anotherTab": "Wallet open in another tab — messaging paused here",
  "messaging.unsupported": "Messaging isn't supported in this browser — contacts still work",
  "messaging.failed": "Messaging couldn't start — it will retry when you return to this tab",
  "messaging.starting": "Messaging is still starting up — try again in a moment",
  "passkey.unasked": "The passkey that answered is not the one this browser asked for",
  "deposit.registrationMoved":
    "This deposit's registration has moved on, so the sweep was stopped before signing. Close and reopen the deposit for its current options.",
  "migration.noResolverRegistry": "The source deployment has no resolver registry",
  "deposit.broadcastDropped": "The network dropped the broadcast",
  "deposit.broadcastFailed": "The address was not published",
  "deposit.addressUnpublished": "This address is no longer published",
  "deposit.addressRetired": "This address is no longer in use",
  "deposit.belowFee": "Amount must exceed the deposit fee ({fee} {symbol})",
  "deposit.overCap": "This amount is over the network's maximum per deposit",
  "deposit.fundingReverted": "Funding transfer {hash} reverted",
  "deposit.fundingFailed": "The funding transaction failed or was replaced. Try again.",
  "deposit.switchNetwork": "Switch to the registration network first.",
  "deposit.mintUnavailable":
    "Minting test tokens isn't available through the browser bridge — use a browser with an injected wallet",
} as const satisfies Partial<Record<ErrorCode, string>>
