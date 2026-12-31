/**
 * Across's attribution and terms box on a cross-chain review, and the sheet that says what Across
 * is. Legal's wording; the terms themselves are in zk.money's Terms of Use.
 */
export default {
  powered: "Powered by Across",
  aboutLabel: "What is Across?",
  accept:
    "I have read and accept the {acrossTerms} and {zkMoneyTerms}, I have read the {acrossPrivacy}, and I understand that Across, not zk.money, carries out cross-chain transfers.",
  acrossTerms: "Across Terms of Service",
  zkMoneyTerms: "zk.money's Terms of Use",
  acrossPrivacy: "Across Privacy Policy",
  links: "{acrossTerms} · {acrossPrivacy}",
  updated: "Across updated its terms on {date}.",
  about: {
    title: "What is Across?",
    body: "Across is an independent cross-chain bridge run by Risk Labs. zk.money integrates it to allow you to move money between Ethereum and other networks. Across's relayers deliver your funds on the other network and keep Across's fee. zk.money doesn't run Across, hold your funds while they're in transit, or control when a transfer completes. Across may refuse transfers for sanctioned persons or from restricted territories.",
  },
} as const
