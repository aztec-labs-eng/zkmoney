export default {
  title: "Approve with {approver}",
  lead: "Your backup's saved. Now confirm it with the passkey you signed in with.",
  pick: "When your browser asks, pick your sign-up passkey, not the new one",
  approve: "Approve with {approver}",
  cancel: "Cancel",
  tryAgain: "Try again",
  // Proposed: the design folds paying into step 2 (D3) and has no frame between the two prompts.
  ready: {
    title: "Getting ready to pay",
    lead: "Your backup's approved. Next, you pay the network fee with {approver}.",
    detail: "Approved · getting the payment ready",
    pay: "Pay",
  },
  // Proposed, as above.
  pay: {
    title: "Pay with {approver}",
    lead: "Your backup's approved. Pay the network fee to add it to your account. Once paid, it can't be cancelled.",
    detail: "Approved · now pay {amount}",
    cost: "Cost",
    time: "Time",
    timeValue: "Up to {minutes} min",
    pay: "Pay {amount}",
  },
  // Proposed: the prompt offers only the sign-up passkey, so a wrong pick ends as a closed prompt.
  closed: {
    lead: "The window closed before you approved. When it opens again, pick your sign-up passkey, not the new one.",
    detail: "Prompt closed, try again",
  },
} as const
