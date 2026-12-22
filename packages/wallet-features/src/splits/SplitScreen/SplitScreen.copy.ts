export default {
  back: "Back",
  untitled: "Split a bill",
  tag: "@{tag}.zk.money",
  line: "{first} · {second}",
  plus: "+{amount}",
  scanToPayShare: "Scan to pay a share",
  scanToPayYours: "Scan to pay your share",
  eachPays:
    "Each person pays {each}. They can use zk.money, any Ethereum wallet, or your bank details.",
  eachPaysNoWays: "Each person pays {each}. They can use zk.money or any Ethereum wallet.",
  ownAmount:
    "Everyone picks their name and pays their own amount, with zk.money, any Ethereum wallet, or your bank details.",
  ownAmountNoWays:
    "Everyone picks their name and pays their own amount, with zk.money or any Ethereum wallet.",
  fullScreen: "Full screen",
  share: "Share",
  shareTitle: "Pay your share",
  copyLink: "Copy link",
  copied: "Copied",
  cancel: "Cancel request",
  paidCount: "{paid} of {count} paid",
  /** A split's feed row: how many paid, then the time. */
  paidCountAt: "{paid} of {count} paid · {time}",
  paidOfOwed: "{paid} of {owed}",
  everyonePaid: "Everyone’s paid",
  fullyPaid: "Anyone who opens the link now sees it’s fully paid.",
  done: "Done",
  cryptoWallet: "Crypto wallet",
  confirmedByYou: "Confirmed by you",
  hasntPaid: "Hasn’t paid yet",
  // Proposed.
  declined: "Declined",
  saysPaid: "Says they paid by {method}",
  saysPaidAmount: "Says they paid {amount} by {method}",
  saysPaidAnotherWay: "Says they paid another way",
  confirm: "Confirm",
  // Proposed.
  markPaid: "Mark as paid",
  anyoneCanPay: "Anyone can pay with the link",
  openPlace: "1 more person can pay with the link",
  openPlaces: "{count} more people can pay with the link",
  someone: "Someone",
  confirmTitle: "Did the payment arrive?",
  confirmBody:
    "{name} says they sent {amount} by {method}. We can’t see bank payments, so check your bank app before you confirm.",
  confirmBodyApp:
    "{name} says they sent {amount} by {method}. We can’t see these payments, so check {method} before you confirm.",
  confirmBodyAnotherWay:
    "{name} says they sent {amount} another way. We can’t see these payments, so check before you confirm.",
  // Proposed.
  markTitle: "Mark this share as paid?",
  markBody:
    "Check that {amount} reached you first. Everyone with the link will see this share as paid, and you can’t undo it.",
  from: "From",
  amount: "Amount",
  paidInto: "Paid into",
  notYet: "Not yet",
  yesArrived: "Yes, it arrived",
  confirmFailed: "That wasn't saved. Try again.",
  cancelFailed: "Your request wasn't cancelled. Try again.",
  cancelled: "You cancelled this request.",
  close: "Close",
} as const
