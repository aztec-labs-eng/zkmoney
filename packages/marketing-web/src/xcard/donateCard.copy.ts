export default {
  brand: "zk.money",
  subtitle: "Private by default",
  // Proposed copy, pending review.
  verified: "Verified by zk.money",
  unverified: (address: string) => `Unverified · ${address}`,
  live: "Live",
  raised: "Raised with zk.money",
  donations: (count: number) =>
    `${count.toLocaleString("en-US")} donation${count === 1 ? "" : "s"} · Private by default`,
  totalUnavailable: "Total not available right now",
  other: "Other",
  otherLabel: "Amount in dollars",
  presets: "Choose a set amount",
  upTo: (max: string) => `Up to ${max}`,
  overMax: (max: string) => `Enter up to ${max}`,
  enterAmount: "Enter an amount",
  loading: "Getting the latest total…",
  donate: (amount: string) => `Donate ${amount}`,
  unseen: "Your donation is private by default.",
  terms: "Donation terms",
  donateTo: (title: string) => `Donate to ${title}`,
  openedTitle: "Finish in zk.money",
  openedBody: (amount: string) =>
    `We opened zk.money in a new tab so you can confirm your ${amount} donation with your passkey.`,
  openWallet: "Open zk.money",
  // Proposed copy, pending review.
  tapPostLink: "To donate, tap the post's link",
  tapToCopy: "Or tap an amount to copy its link",
  pasteToDonate: "Copied. Paste it in your browser",
  copyByHand: "Copy this into your browser",
  missingTitle: "Donation link not found",
  missingBody: "Check the link you followed.",
} as const
