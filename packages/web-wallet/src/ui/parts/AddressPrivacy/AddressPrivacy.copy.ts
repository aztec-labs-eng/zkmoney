export default {
  checking: "Checking address activity…",
  retry: "Retry",
  /** A known destination recognized in place of the privacy rating, by destination. */
  known: {
    etherfi: {
      title: "ether.fi address",
      body: "This looks like an ether.fi card. We'll save it as ether.fi for next time.",
    },
  },
  etherscan: "Want to check this address's onchain activity?",
  openEtherscan: "Open Etherscan",
  /** One phrase per ring segment, joined into the card's summary. */
  segments: {
    activity: { clear: "no activity", weak: "has activity" },
    linked: { clear: "never used with zk.money", weak: "used with zk.money before" },
    identity: { clear: "no public name", weak: "has a public name" },
    /** The same phrases opening a sentence. */
    lead: {
      activity: { clear: "No activity", weak: "Has activity" },
      linked: { clear: "Never used with zk.money", weak: "Used with zk.money before" },
      identity: { clear: "No public name", weak: "Has a public name" },
    },
    /** The answered phrases as one sentence, by how many answered. */
    summary: {
      one: "{first}.",
      two: "{first}, {second}.",
      three: "{first}, {second}, {third}.",
    },
  },
} as const
