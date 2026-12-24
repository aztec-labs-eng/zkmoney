export default {
  /** Settings' ID verification row. */
  credential: {
    // Proposed copy, pending review.
    title: "ID verification",
    none: "Not verified",
    valid: "Valid until {date}",
    renew: "Valid until {date}. Verify again to keep your higher limit.",
  },
  /** The verify sheet. */
  verify: {
    // Proposed copy, pending review.
    title: "Verify your ID",
    close: "Close",
    intro:
      "Scan the code with your phone's camera and follow the steps in zkPassport. Keep your passport ready.",
    codeLabel: "zkPassport request code",
    openOnPhone: "On this phone? Open zkPassport",
    opening: "Opening the request",
    phone: {
      received: "Approve the request in zkPassport",
      proving: "Proving on your phone. Keep zkPassport open",
      proved: "Proof received",
    },
    issuing: "Verifying your ID",
    done: "Your ID is verified",
    doneNote: "Your deposit limit is now higher.",
    /** With the figures, once read. `from` is the limit without a verified ID. */
    doneNoteLimit: "Your deposit limit is now {to}, up from {from}.",
    /** The same two notes for a sheet opened from a withdrawal. */
    withdrawalDoneNote: "Your withdrawal limit is now higher.",
    withdrawalDoneNoteLimit: "Your withdrawal limit is now {to}, up from {from}.",
    finish: "Done",
    retry: "Try again",
  },
  /** What the user's phone shows of a credential request. */
  request: {
    name: "zk.money",
    // Proposed copy, pending review.
    purpose: "Verify your ID to make verified deposits",
    /** The purpose of a request opened from a withdrawal. */
    withdrawalPurpose: "Verify your ID for a higher withdrawal limit",
  },
  /** The `issue` Operation's line, after its verb ("Verifying"). */
  summary: "your ID",
} as const
