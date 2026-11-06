export default {
  title: "This is taking longer than usual",
  // Proposed: the design names the balance ("Your $98.80 is safe"), which the sheet doesn't read.
  lead: "The network is slow right now. Your funds are safe, and we'll keep trying.",
  // Proposed: the move waits for the account's sponsored transactions to renew.
  leadUses:
    "Your account has no sponsored transactions left right now. Your funds are safe, and we'll finish once they renew.",
  cancel: "Can I cancel?",
  cancelValue: "Not after paying",
  checkAgain: "Check again",
} as const
