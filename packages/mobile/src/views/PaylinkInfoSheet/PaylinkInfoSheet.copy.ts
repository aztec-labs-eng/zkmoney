export const copy = {
  title: "Send funds via paylink",
  /** The web wallet's wording without a voucher, then with one. */
  lead: {
    account:
      "A private link that carries funds. Share it with anyone. They'll need a zk.money account to claim.",
    anyone: "A private link that carries funds. Share it with anyone, no zk.money account needed.",
  },
  steps: {
    share: [
      "Set an amount, share the link",
      "Message, email or QR code. The funds wait in the link, privately.",
    ],
    receive: {
      title: "They choose how to receive",
      account:
        "With a zk.money account, receive free and instantly in zk.money, or to any Ethereum address for a fee.",
      anyone: "Free and instant to zk.money, or to any Ethereum address for a fee.",
    },
    takeBack: [
      "Not claimed? Take it back",
      "Only you can reclaim the funds while the link is unclaimed.",
    ],
  },
  gotIt: "Got it!",
} as const
