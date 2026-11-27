export default {
  title: "Add a backup passkey",
  lead: "A backup passkey lets you recover access to your account.",
  back: "Back",
  cost: "Cost",
  costValue: "About {amount}",
  costHint: {
    title: "How the cost adds up",
    fixed: "Service fees, which don't change",
    // Gas, and Faster's tip.
    network: "Network fees, which vary",
    note: "You'll see the exact amount before you pay.",
  },
  time: "Time",
  timeValue: "About {minutes} min",
  next: "What happens next?",
  steps: {
    save: "Save your backup passkey",
    approve: "Approve it with your current passkey",
    move: "Move money to your new account",
    doneIn: "Done in about {minutes} min",
  },
  // Request links made before the add stop working once it moves the account.
  requestLinks: {
    title: "Old request links will stop working",
    body: "Once your backup is set up, create new ones.",
  },
  links: {
    one: "Your open payment link will be cancelled",
    oneDetail: "Its funds move with your balance.",
    many: "Your {count} open payment links will be cancelled",
    manyDetail: "Their funds move with your balance.",
  },
  // Opens the picker.
  choose: "Choose where to save it",
  // Opens the browser's passkey prompt where there is no picker.
  continue: "Continue",
} as const
