export default {
  questions: {
    used: {
      question: "Used with zk.money?",
      body: "Sending to a wallet you deposited from links the two.",
    },
    transactions: {
      question: "Has transactions?",
      body: "An address with no history has nothing to link to.",
    },
    named: {
      question: "Publicly named?",
      body: "ENS names, exchanges and known apps show who receives.",
    },
  },
  rated: "How privacy is rated",
  fresh: "Use a fresh address",
  close: "Close",
  ratedBody: "The ring rates the privacy level of each segment by answering a specific question.",
  legend: { clear: "Clear", weak: "At risk", direct: "Exposed" },
  levels: {
    full: "Fully private",
    fullCount: "3 green",
    partial: "Highly, partly or low",
    partialCount: "1 to 3 gold or grey",
    exposed: "Exposed",
    exposedCount: "1 or more pink",
  },
  gotIt: "Got it",
} as const
