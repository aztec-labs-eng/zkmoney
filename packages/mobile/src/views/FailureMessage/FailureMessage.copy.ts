import depositCopy from "@obsidion/wallet-features/deposit/DepositScreen/DepositScreen.copy"
import sendFromWalletCopy from "@obsidion/wallet-features/deposit/sendFromWallet.copy"
import errors from "@obsidion/wallet-features/errorCatalog.copy"
import withdrawCopy from "@obsidion/wallet-features/withdraw/WithdrawFlow/WithdrawFlow.copy"
import type { FailureCopy } from "../../logic/failure/failure"
import { fill } from "../../logic/fill/fill"

const { claiming, tagFallback } = depositCopy

/**
 * A failure's tile, by code: a title that says what happened, a line with what to do next, and a
 * tone. The Paper page "Errors (app)" draws them. A tile names no error code, and says whether money
 * moved only for a payment.
 */
export const copy: FailureCopy = {
  byCode: {
    "config.invalid": "The app's settings are wrong.",
    "wallet.notReady": {
      title: "zk.money is still starting",
      body: "Try again in a moment.",
      tone: "warn",
    },
    // The page took the request and went away before it answered, so it may still finish.
    "wallet.lost": {
      title: "Still pending",
      body: "Wait for it to finish before you try again.",
      tone: "warn",
    },
    "account.unlockFailed": {
      title: "That passkey didn't log in",
      body: "Try again, or use a passkey saved on another device.",
    },
    "tx.failed": {
      title: "Money not sent",
      body: "This payment didn't go through. Your money is still in your Wallet.",
    },
    "operation.running": {
      title: "Another payment is on its way",
      body: "Try again when it's done.",
      tone: "warn",
    },
    "passkey.unasked": {
      title: "That passkey isn't for this account",
      body: "Use the passkey you logged in with, then try again.",
    },
    "passkey.none": { title: "No zk.money passkey on this phone", tone: "neutral" },
    "passkey.noScreenLock": {
      title: "Set a screen lock first",
      body: "A passkey needs one. Set it in Settings, then come back.",
      tone: "warn",
    },
    "passkey.unverified": {
      title: "Passkeys aren't ready on this iPhone",
      body: "Try again in a few minutes.",
      tone: "warn",
    },
    "contact.unregistered": { title: "No account uses that @tag", tone: "neutral" },
    // Proposed copy, pending review: the web wallet's words for a payee who has not upgraded.
    "contact.notUpgraded": {
      title: "They haven't upgraded yet",
      body: "Try again once they do.",
      tone: "neutral",
    },
    "contact.unavailable": {
      title: "Requests need a @tag",
      body: "This account has no @tag.",
      tone: "neutral",
    },
    /** A request's @tag names another account than the one it was made for. `{tag}` is the payee's. */
    "contact.requestMismatch": errors["contact.requestMismatch"],
    "sponsorship.paused": {
      title: "Payments aren't available on this network yet",
      tone: "neutral",
    },
    "sponsorship.feesTooHigh": {
      title: "Network fees are high right now",
      body: "Try again in a few minutes.",
      tone: "warn",
    },
    "bridge.quoteFailed": withdrawCopy.amount.quoteFailed,
    "withdraw.bridgeRepriced": sendFromWalletCopy.progress.repriced,
    // Proposed copy, pending review: a request to a contact that didn't reach them. No money moves.
    "contact.cannotReceive": {
      title: "This contact can't receive requests yet",
      body: "Share a request link from Receive instead.",
      tone: "neutral",
    },
    "request.undelivered": {
      title: "Request not delivered",
      body: "@{tag} didn't get it. Try again in a moment.",
    },
    "messaging.failed": {
      title: "Requests aren't ready yet",
      body: "Try again in a minute.",
      tone: "warn",
    },
    "messaging.unsupported": {
      title: "This phone can't send requests to contacts",
      body: "Share a request link from Receive instead.",
      tone: "neutral",
    },
    // A phone key's log-in that didn't open the account, an app code.
    "phoneKey.refused": "Your phone key didn't open this account. Log in with your passkey.",
    // The phone's faces or fingerprints changed since the key was made.
    "phoneKey.invalidated": "This phone key no longer works. Log in with your passkey.",
    // The phone no longer holds the account's phone key.
    "phoneKey.missing":
      "This account's phone key isn't on this phone anymore. Log in with your passkey.",
    // Face ID or the fingerprint check didn't approve the key, as after too many misses or in a
    // lockout, or the phone failed to ask.
    "phoneKey.unavailable":
      "This phone couldn't check it's you. Try again, or log in with your passkey.",
    // A deposit address asked for while the account's @tag still registers.
    "registration.pending": {
      title: fill(claiming.note, { tag: tagFallback }).replace(/\.$/, ""),
      tone: "neutral",
    },
    // Proposed copy, pending review: a key's add runs, so another add, a way in or Remove waits.
    "backupPasskey.attemptPending": {
      title: "A key is still being added on this phone",
      body: "Finish adding it first.",
      tone: "warn",
    },
  },
  unreachable: {
    title: "Can't reach the network",
    body: "Check your connection, then try again.",
    tone: "warn",
  },
  fallback: "Something went wrong.",
}

// Proposed copy, pending review.
export const tryAgain = "Try again"

/** On the tile of a phone with no screen lock, which a passkey needs. */
export const openSettings = "Open Settings"
