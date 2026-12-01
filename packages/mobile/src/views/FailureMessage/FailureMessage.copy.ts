import type { FailureCopy } from "../../logic/failure/failure"

export const copy: FailureCopy = {
  byCode: {
    "config.invalid": "The app's settings are wrong.",
    "wallet.notReady": "The wallet is still starting. Try again in a moment.",
    "account.unlockFailed": "That passkey couldn't sign in.",
    "tx.failed": "The payment didn't go through.",
    "operation.running": "Another payment is on its way. Wait for it to finish.",
    "passkey.unasked": "Another passkey signed. Use the one you signed in with.",
    "passkey.none": "There's no zk.money passkey on this phone.",
    // Proposed copy, pending review: a phone with no screen lock, at sign-up and at log-in.
    "passkey.noScreenLock":
      "This phone has no screen lock, which a passkey needs. Set one in Settings, then try again. No money moved.",
    "contact.unregistered": "No account uses that @tag.",
    // Proposed copy, pending review: the web wallet's words for a payee who has not upgraded.
    "contact.notUpgraded": "They haven't upgraded yet. You can pay them once they upgrade.",
    "contact.unavailable": "Requests need a @tag, and this passkey carries none.",
    "sponsorship.paused": "Payments aren't available on this network yet.",
    "sponsorship.feesTooHigh": "Network fees are too high right now. Your money wasn't sent.",
  },
  unreachable: "zk.money can't reach the network. Check your connection and try again.",
  fallback: "Something went wrong.",
}

// Proposed copy, pending review.
export const tryAgain = "Try again"
