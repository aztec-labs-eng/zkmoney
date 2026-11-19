export default {
  title: "Wallet",
  currency: "USD",
  toggleBalance: "Toggle balance visibility",
  caption: "Available to spend",
  syncing: "Syncing deposits",
  syncingProgress: "Syncing deposits - {percent}%",
  actions: {
    deposit: "Deposit",
    request: "Request",
    send: "Send",
    move: "Move",
    withdraw: "Withdraw",
  },
  transactions: "Transactions",
  viewAll: "View all",
  noTransactions: "No transactions yet",
  depositFunds: "Deposit funds",
  requests: {
    title: "Requests",
    // Proposed copy, pending review.
    body: "Ask for funds and see what is owed.",
  },
  paylinks: {
    title: "Paylinks",
    body: "Funds you sent by link, not claimed yet.",
  },
  invite: {
    title: "Invite friends",
    body: "Share your link so they can join zk.money.",
    copy: "Copy invite link",
    copied: "Invite link copied",
    // Proposed copy, pending review.
    copyLink: "Copy link",
    share: "Share",
  },
} as const
