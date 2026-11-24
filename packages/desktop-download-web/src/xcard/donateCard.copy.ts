// Proposed copy, pending review.
export default {
  brand: "zk.money",
  subtitle: "Private by default",
  live: "Live",
  raised: "Raised with zk.money",
  donations: (count: number) =>
    `${count.toLocaleString("en-US")} ${
      count === 1 ? "donation" : "donations"
    } · donors stay private`,
  totalUnavailable: "Total unavailable right now",
  other: "Other",
  otherLabel: "Amount in dollars",
  presets: "Choose a set amount",
  upTo: (max: string) => `Up to ${max}`,
  overMax: (max: string) => `Enter up to ${max}`,
  enterAmount: "Enter an amount",
  loading: "Getting the latest total…",
  donate: (amount: string) => `Donate ${amount}`,
  unseen: (title: string) => `${title} never sees who you are.`,
  terms: "Donation terms",
  donateTo: (title: string) => `Donate to ${title}`,
  openedTitle: "Finish in zk.money",
  openedBody: (amount: string) =>
    `We opened zk.money in a new tab so you can confirm your ${amount} donation with your passkey.`,
  openWallet: "Open zk.money",
  missingTitle: "Donation link not found",
  missingBody: "Check the link you followed, or try again in a minute.",
  passed: (milestone: string) => `Passed ${milestone}`,
} as const
