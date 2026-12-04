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
  },
  /** What the user's phone shows of a credential request. */
  request: {
    name: "zk.money",
    purpose: "Verify your ID to use your Verified account",
  },
  /** The `issue` Operation's line, after its verb ("Verifying"). */
  summary: "your ID",
} as const
