/** A payment a payer said they made another way, as its requester reads and confirms it. */
export default {
  saysPaid: "Says they paid by {method}",
  saysPaidAnotherWay: "Says they paid another way",
  confirm: "Confirm",
  someone: "Someone",
  confirmTitle: "Did {name}’s payment arrive?",
  confirmBody:
    "{name} says they sent {amount} by {method}. We can’t see bank payments, so check your bank app before you confirm.",
  confirmBodyApp:
    "{name} says they sent {amount} by {method}. We can’t see these payments, so check {method} before you confirm.",
  confirmBodyAnotherWay:
    "{name} says they sent {amount} another way. We can’t see these payments, so check before you confirm.",
  from: "From",
  amount: "Amount",
  reference: "Reference",
  paidInto: "Paid into",
  notYet: "Not yet",
  yesArrived: "Yes, it arrived",
  confirmFailed: "That wasn't saved. Try again.",
  close: "Close",
} as const
