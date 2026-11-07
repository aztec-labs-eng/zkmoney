export default {
  lead: "Your backup's saved. Now confirm it with the passkey you signed in with.",
  pick: "When your browser asks, pick your sign-up passkey, not the new one",
  // Proposed: the prompt offers only the sign-up passkey, so a wrong pick ends as a closed prompt.
  closed:
    "The window closed before you approved. When it opens again, pick your sign-up passkey, not the new one.",
  cancel: "Cancel",
  // Proposed: the design folds paying into step 2 (D3) and has no frame between the two prompts.
  ready: {
    title: "Getting ready to pay",
    lead: "Your backup's approved. Next, you pay for it with {approver}. You can close the tab meanwhile.",
    detail: "Approved · getting the payment ready",
    pay: "Pay",
  },
  // Proposed, as above.
  pay: {
    title: "Pay with {approver}",
    lead: "Your backup's approved. Paying adds it to your account, and once paid it can't be cancelled.",
    detail: "Approved · now pay {amount}",
    cost: "Cost",
    breakdown: "How the cost adds up",
    note: "Paying sends {sent} from your balance, and {back} of it comes back once the backup is added.",
    time: "Time",
    timeValue: "Up to {minutes} min",
    pay: "Pay {amount}",
  },
  // Proposed: no frame shows the note beside Cancel.
  stays: {
    title: "If you cancel",
    body: "The approval you gave stays usable until your account next changes.",
  },
} as const
