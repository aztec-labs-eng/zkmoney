export default {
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
  // B8's button before the payment is priced.
  pay: "Approve and pay",
} as const
