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
    "contact.unregistered": "No account uses that @tag.",
    "contact.unavailable": "Requests need a @tag, and this passkey carries none.",
    "sponsorship.paused": "Sponsored payments are paused. Nothing was sent. Try again later.",
    "sponsorship.feesTooHigh":
      "Network fees are too high right now. Nothing was sent, and your funds are safe.",
    "sponsorship.allowanceExhausted":
      "You have no sponsored payments left right now. Nothing was sent. Try again later.",
    "sponsorship.unconfirmed":
      "The app couldn't confirm this payment is sponsored. Nothing was sent. Try again in a moment.",
    "sponsorship.registrationPending":
      "Your account is still being set up on the network. Try again in a few minutes.",
    "account.outdated": "This account changed on another device. Sign out and sign in again.",
    "account.rotated":
      "Payments from an account with a backup passkey aren't in the app yet. Nothing was sent. Send from the zk.money web wallet.",
  },
  unreachable: "zk.money can't reach the network. Check your connection and try again.",
  fallback: "Something went wrong.",
}
