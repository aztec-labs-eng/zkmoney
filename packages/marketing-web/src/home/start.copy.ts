export const start = {
  title: "Two ways to start",
  random: {
    tag: "@private-otter",
    title: "Random tag",
    features: {
      pay: "Private payments to any tag",
      paylinks: "Paylinks and QR codes",
      savings: "Savings with no lockup",
      invest: "Investing in ether",
    },
    price: "Free",
    cta: "Start with a tag",
  },
  own: {
    tag: "@hodlpanda",
    title: "Your own tag",
    features: {
      verify: "Verify your old wallet",
      pick: "Pick the tag you want",
      all: "Everything in Random tag",
    },
    price: "$5",
    priceNote: "Free for past zk.money users",
    cta: "Choose your own tag",
  },
  fees: {
    zero: "$0",
    inside: "fees on payments inside zk.money",
    edges: "Small flat fee to add or withdraw money",
    link: "Fees and limits",
  },
} as const
