export default {
  title: "Withdraw to fiat",
  close: "Close",
  subtitle: "Sell with Transak. zk.money sends the funds to the address Transak gives you.",
  opening: "Opening Transak…",
  sessionFailed: "Couldn't open Transak. Try again later.",
  incomplete: "Transak didn't send a deposit address in ETH on Ethereum. Start a new order.",
  noAmount: "Transak's order has no fiat amount to withdraw.",
  walletName: "Transak",
  status: {
    title: "Withdrawal sent to Transak",
    body: "The funds reach Transak's address in about 15 to 40 minutes. The bell tracks the withdrawal. Transak staging takes only ETH on Sepolia, so this order stays unpaid and expires.",
    order: "Transak order",
    expires: "Order expires",
    payout: "Payout",
    done: "Done",
  },
} as const
