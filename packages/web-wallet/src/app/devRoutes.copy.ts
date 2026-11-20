export default {
  title: {
    "deposit": "Deposit mocks",
    "withdraw": "Withdraw mocks",
    "pay": "Pay mocks",
    "doubler": "Doubler mocks",
    "game": "Games page mocks",
    "long-shot": "Long shot mocks",
    "long-shot-game": "Long shot games page mocks",
  },
  hint: {
    "deposit": "Add ?network=base|arbitrum|optimism|ethereum or ?coin=USDT to any link.",
    "withdraw": "",
    "pay":
      "A $25 request. Add ?tag=, ?network=base|arbitrum|optimism or ?coin=USDT to a bridge link.",
    "doubler": "A fake client: nothing here touches a chain. Add ?wait=<seconds> to a flip.",
    "game": "A fake open and games: nothing here touches a chain. Add ?wait=<seconds> to the open.",
    "long-shot": "A fake client: nothing here touches a chain. Add ?wait=<seconds> to a shot.",
    "long-shot-game":
      "A fake open and games: nothing here touches a chain. Add ?wait=<seconds> to the open.",
  },
  notSeeded: "Open this page in demo mode (?demo=fresh) to see the mock.",
} as const
