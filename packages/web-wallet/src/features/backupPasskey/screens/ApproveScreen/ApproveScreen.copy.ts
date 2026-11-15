export default {
  step: "Step {step} of 4",
  title: "Approve adding your backup {kind}",
  lead: "Your account only accepts a new passkey when your current one approves it.",
  kind: { key: "security key", passkey: "passkey" },
  adding: "Adding",
  added: "Backup {kind}",
  saved: "Saved just now",
  approveWith: "Approve with",
  // The passkey that approves, as a row.
  passkey: "Sign-up passkey",
  // The row's detail for a passkey with no name or known manager, as the key list words it.
  unnamed: "Your current passkey",
  pick: "When your browser asks, pick your {approver} passkey, not the new {kind}.",
  pickUnnamed: "When your browser asks, pick your sign-up passkey, not the new {kind}.",
  // The prompt offers only the sign-up passkey, so a wrong pick ends as a closed prompt.
  closed: "The window closed before you approved.",
  confirm: "Approve adding {kind}",
  cancel: "Cancel",
  // Step 2, between the approval's prompt and the payment's.
  ready: {
    title: "Getting ready to pay",
    lead: "Your backup's approved. Next, you pay for it with {approver}. You can close the tab meanwhile.",
    detail: "Getting the payment ready",
    pay: "Pay",
  },
  pay: {
    title: "Pay the network fee",
    lead: "Your backup's approved. Paying adds it to your account, and once paid it can't be cancelled.",
    detail: "Now pay {amount}",
    // Proposed: the account the funding leaves, and its balance.
    from: "Paying from",
    account: "Main Account",
    accountBalance: "Main Account · {balance}",
    // Proposed.
    fee: "Fee",
    // Proposed.
    breakdown: "How the fee adds up",
    // Proposed.
    total: "Total",
    speed: "Speed",
    time: "Time",
    timeValue: "About {minutes} min",
    pay: "Pay {amount}",
  },
} as const
