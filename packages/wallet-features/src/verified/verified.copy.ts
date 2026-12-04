export default {
  account: "Verified account",
  accountNote: "Verified deposits · private",
  nav: "Verified",
  activityTitle: "Verified activity",
  credential: {
    title: "ID verification",
    none: "Not verified yet",
    valid: "Valid until {date}",
    renew: "Valid until {date}. Verify again to keep depositing.",
    action: { none: "Verify", renew: "Verify again" },
  },
  verify: {
    title: "Verify your ID",
    close: "Close",
    intro:
      "Scan the code with your phone's camera and follow the steps in zkPassport. Keep your passport ready.",
    codeLabel: "zkPassport request code",
    opening: "Opening the request",
    phone: {
      received: "Approve the request in zkPassport",
      proving: "Proving on your phone. Keep zkPassport open",
      proved: "Proof received",
    },
    issuing: "Verifying your ID",
    done: "Your ID is verified",
    doneNote: "Your Verified account is ready for deposits.",
    finish: "Done",
    retry: "Try again",
  },
  /** What the user's phone shows of a credential request. */
  request: {
    name: "zk.money",
    purpose: "Verify your ID to use your Verified account",
  },
  /** The `issue` Operation's line, after its verb ("Verifying"). */
  summary: "your ID",
} as const
