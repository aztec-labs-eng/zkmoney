import type { FailureCopy } from "../../logic/failure/failure"

export const copy: FailureCopy = {
  byCode: {
    "wallet.notReady": "The wallet is still starting. Try again in a moment.",
    // Proposed copy for the codes the mobile app's page raises, pending review: the catalog's words.
    "account.unlockFailed": "Authentication failed. Try again to unlock your account.",
  },
  fallback: "Something went wrong.",
}
