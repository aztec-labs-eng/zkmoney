import type { FailureCopy } from "../../logic/failure/failure"

export const copy: FailureCopy = {
  byCode: {
    "wallet.notReady": "The wallet is still starting. Try again in a moment.",
    "account.unlockFailed": "That passkey couldn't sign in.",
  },
  fallback: "Something went wrong.",
}
