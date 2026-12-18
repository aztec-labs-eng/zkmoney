/** Across's terms on a cross-chain review, and the sheet that says what Across is. Legal's wording. */
export default {
  powered: "Powered by Across",
  aboutLabel: "What is Across?",
  carriedOut:
    "Transfers between Ethereum and other networks are carried out by Across Protocol, a third-party bridge run independently by Risk Labs, and by Across's independent relayers. They are not carried out by zk.money or Obsidion Labs Limited. Once you transfer to Across, zk.money can't speed up, reverse or redirect the transfer.",
  refunds:
    "If a transfer isn't completed, any refund is made under Across's terms. For withdrawals, the funds are returned as USDC or USDT to a single-use contract on Ethereum, and you recover them from the Activity tab on zk.money, paying Ethereum network fees.",
  governed:
    "Cross-chain transfers are governed by {zkMoneyTerms} and by the {acrossTerms}, which you accept directly with Risk Labs. The Across terms have their own governing law, arbitration and class-action waiver. Across collects and uses data under its own {acrossPrivacy}, including your IP address, device and browser details, and the networks, addresses and amounts of your transfer.",
  zkMoneyTerms: "zk.money's Terms of Use",
  acrossTerms: "Across Terms of Service",
  acrossPrivacy: "Privacy Policy",
  acrossPrivacyFull: "Across Privacy Policy",
  accept:
    "I have read and accept the Across Terms of Service and zk.money's Terms of Use, I have read the Across Privacy Policy, and I understand that Across, not zk.money, carries out cross-chain transfers.",
  links: "{acrossTerms} · {acrossPrivacy}",
  about: {
    title: "What is Across?",
    body: "Across is an independent cross-chain bridge run by Risk Labs. zk.money integrates it to allow you to move money between Ethereum and other networks. Across's relayers deliver your funds on the other network and keep Across's fee. zk.money doesn't run Across, hold your funds while they're in transit, or control when a transfer completes. Across may refuse transfers for sanctioned persons or from restricted territories.",
  },
} as const
