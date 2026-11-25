export default {
  "withdrawal.interrupted":
    "This withdrawal was interrupted before it finished. The amount is still in your balance.",
  "withdrawal.reorged": "Your withdrawal didn't go through. The network undid it.",
  "withdrawal.dropped": "Your withdrawal didn't go through. You can try again.",
  "withdrawal.droppedLink": "Your withdrawal didn't go through. You can try the link again.",
  // Proposed: the error this replaces named the tab's state after the colon.
  "withdrawal.inactiveTab": "This tab is not the active zk.money tab.",
  "withdrawal.failed": "Withdrawal failed",
  "sponsorship.paused": "Nothing was sent. Try again later.",
  "sponsorship.feesTooHigh":
    "Nothing was sent. Aztec network fees are too high right now. Your money is safe, and " +
    "you can try again when fees settle.",
  "sponsorship.allowanceExhausted":
    "Nothing was sent. Your account has used up its sponsored allowance for now. " +
    "Settings shows when it renews.",
} as const
