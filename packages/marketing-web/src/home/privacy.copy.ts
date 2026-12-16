export const privacy = {
  title: "Private by default",
  lede: "Only you and the people you pay see the details. The blockchain doesn’t.",
  rating: "See zk.money’s rating on ETHBEAT",
  points: {
    balance: {
      title: "Your balance is yours to see",
      text: "No one can look up how much money you have. Only your wallet can read it.",
    },
    payments: {
      title: "Only you two see a payment",
      text: "When you pay someone on zk.money, no name or amount reaches a public chain.",
    },
    public: {
      title: "You know what’s public",
      text: "Adding money and taking it out show up on Ethereum, like with any wallet. Payments and balances inside zk.money stay private.",
    },
  },
  views: {
    label: "Who sees what",
    you: "You see",
    chain: "The blockchain sees",
  },
  demo: {
    balance: "$1,359",
    cents: ".15",
    sentTo: "Sent to",
    recipient: "@gmkai",
    meta: "Private payment · Today",
    amount: "−$42.00",
    note: "Only you and the recipient can see this",
  },
} as const
