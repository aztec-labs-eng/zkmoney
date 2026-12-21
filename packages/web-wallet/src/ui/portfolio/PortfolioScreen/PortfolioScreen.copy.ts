export default {
  title: "Total value",
  // Proposed copy, pending review.
  currency: "USD",
  toggleBalance: "Toggle balance visibility",
  totalCaption: "Across all accounts",
  accounts: "Accounts",
  wallet: { title: "Wallet", subtitle: "Available to spend" },
  savings: {
    title: "Savings",
    earning: "Earning {apy} combined",
    subtitle: "Earns interest on your money",
  },
  // Proposed copy, pending review: the account renamed from Invest, and what it holds.
  invest: {
    title: "Investments",
    subtitle: "Assets, more coming soon",
  },
  newBadge: "New",
  comingSoon: "Coming soon",
  explore: "Explore",
  promos: {
    label: "Explore zk.money",
    // Proposed copy, pending review.
    split: { title: "Split a bill", body: "One paylink per friend." },
    savings: { title: "Grow your savings", body: "Earn up to {apy} a year." },
    receive: { title: "Receive", body: "Share your QR code." },
    // Proposed copy, pending review.
    eth: { title: "Make ETH private", body: "Add ETH to Investments." },
  },
} as const
