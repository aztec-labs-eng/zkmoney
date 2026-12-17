import sendFromWalletCopy from "@obsidion/wallet-features/deposit/sendFromWallet.copy"
import errors from "@obsidion/wallet-features/errorCatalog.copy"
import withdrawCopy from "@obsidion/wallet-features/withdraw/WithdrawFlow/WithdrawFlow.copy"
import type { FailureCopy } from "../../logic/failure/failure"

export const copy: FailureCopy = {
  byCode: {
    "config.invalid": "The app's settings are wrong.",
    "wallet.notReady": "The wallet is still starting. Try again in a moment.",
    // The page took the request and went away before it answered, so it may still finish.
    "wallet.lost": "It's still pending. Wait for it to finish before you try again.",
    "account.unlockFailed": "That passkey couldn't sign in.",
    "tx.failed": "The payment didn't go through.",
    "operation.running": "Another payment is on its way. Wait for it to finish.",
    "passkey.unasked": "Another passkey signed. Use the one you signed in with.",
    "passkey.none": "There's no zk.money passkey on this phone.",
    "passkey.noScreenLock":
      "This phone has no screen lock, which a passkey needs. Set one in Settings, then try again.",
    "passkey.unverified":
      "This iPhone hasn't confirmed that zk.money can use your passkey yet. Try again later.",
    "contact.unregistered": "No account uses that @tag.",
    // Proposed copy, pending review: the web wallet's words for a payee who has not upgraded.
    "contact.notUpgraded": "They haven't upgraded yet. Try again once they do.",
    "contact.unavailable": "Requests need a @tag, and this passkey carries none.",
    /** A request's @tag names another account than the one it was made for. `{tag}` is the payee's. */
    "contact.requestMismatch": errors["contact.requestMismatch"],
    "sponsorship.paused": "Payments aren't available on this network yet.",
    "sponsorship.feesTooHigh": "Network fees are too high right now. Your money wasn't sent.",
    "bridge.quoteFailed": withdrawCopy.amount.quoteFailed,
    "withdraw.bridgeRepriced": sendFromWalletCopy.progress.repriced,
    // Proposed copy, pending review: a request to a contact that didn't reach them. No money moves.
    "contact.cannotReceive":
      "This contact can't receive requests yet. Share a request link from Receive instead.",
    "request.undelivered": "Your request didn't reach them. Try again.",
    "messaging.failed": "zk.money couldn't get ready to send requests yet. Try again in a minute.",
    "messaging.unsupported":
      "This phone can't send requests to contacts. Share a request link from Receive instead.",
    // Proposed copy, pending review (MOB-243): a phone key's log-in that didn't open the account, an app code.
    "phoneKey.refused": "Your phone key didn't open this account. Log in with your passkey.",
    // Proposed copy, pending review (MOB-243): the phone's faces or fingerprints changed since the key was made.
    "phoneKey.invalidated": "This phone key no longer works. Log in with your passkey.",
    // Proposed copy, pending review (MOB-243): the phone no longer holds the account's phone key.
    "phoneKey.missing":
      "This account's phone key isn't on this phone anymore. Log in with your passkey.",
    // Proposed copy, pending review (MOB-243): Face ID or the fingerprint check didn't approve the key, as
    // after too many misses or in a lockout, or the phone failed to ask.
    "phoneKey.unavailable":
      "This phone couldn't check it's you. Try again, or log in with your passkey.",
    // Proposed copy, pending review: a key's add runs, so another add, a way in or Remove waits.
    "backupPasskey.attemptPending":
      "A key is still being added on this phone. Finish adding it first.",
  },
  unreachable: "zk.money can't reach the network. Check your connection and try again.",
  fallback: "Something went wrong.",
}

// Proposed copy, pending review.
export const tryAgain = "Try again"
