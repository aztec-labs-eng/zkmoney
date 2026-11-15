import type { FailureCopy } from "./failure"

export const copy: FailureCopy = {
  byCode: {
    "config.invalid": "The app's settings are wrong.",
    "wallet.notReady": "The wallet is still starting. Try again in a moment.",
    "account.unlockFailed": "That passkey couldn't sign in.",
  },
  fallback: "Something went wrong.",
}
