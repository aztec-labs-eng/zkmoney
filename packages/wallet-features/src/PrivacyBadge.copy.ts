export default {
  questions: {
    used: {
      question: "Used with zk.money?",
      body: "Sending to a wallet you deposited from links the two.",
    },
    transactions: {
      question: "Has past activity?",
      // Proposed copy, pending review.
      body: "A new address has no past activity that could tie it to you.",
    },
    named: {
      question: "Publicly named?",
      body: "ENS names, exchanges and known apps show who receives.",
    },
  },
  /** Each segment's answer, by the tone it found. */
  answers: {
    deposited: "Deposited from here",
    withdrew: "Withdrew here {n}×",
    withdrewUncounted: "Withdrew to it",
    notUsed: "No",
    transactions: { direct: "Yes", weak: "Yes", clear: "No", unknown: "Unknown" },
    // Proposed copy, pending review.
    transactionsOn: { one: "Yes, on {network}", many: "Yes, on {count} networks" },
    named: "Yes",
    notNamed: "No",
  },
  /** The popover's one line: its worst finding, or none. */
  headline: {
    deposited: "Used with zk.money",
    withdrew: "Used {n}× with zk.money",
    withdrewUncounted: "Withdrew to it before",
    transactions: "Has past activity",
    named: "Publicly named",
    unknown: "Couldn't check its activity",
    clear: "No links found",
  },
  etherfiName: "App · ether.fi",
  rated: "How privacy is rated",
  fresh: "Use a fresh address",
  close: "Close",
  ratedBody: "The ring rates the privacy level of each segment by answering a specific question.",
  legend: { clear: "Clear", weak: "At risk", direct: "Exposed" },
  /** A rated address's privacy level. */
  level: { High: "High", Medium: "Medium", Low: "Low" },
  /** The privacy meter's label: a contact's level, named. */
  meter: { High: "High privacy", Medium: "Medium privacy", Low: "Low privacy" },
  /** Under the explainer, for a zk.money friend. */
  friendNote: "Paid privately on zk.money: no sender, recipient or amount is public.",
  /** How the segments add up to each level. */
  rule: { High: "3 green", Medium: "1 or more yellow", Low: "1 or more red" },
  // Proposed copy, pending review.
  levelsNote: "Whatever the rating, the withdrawal itself is public on Ethereum.",
  gotIt: "Got it",
} as const
