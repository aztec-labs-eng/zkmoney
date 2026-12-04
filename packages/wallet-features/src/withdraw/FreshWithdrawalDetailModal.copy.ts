export default {
  label: "Withdrawal details",
  when: "Withdrawal · {when}",
  status: "Status",
  to: "To",
  network: "Network",
  ethereum: "Ethereum",
  legs: { gas: "Gas", funds: "Funds" },
  fundsUnsent:
    "Only the gas reached this address. The funds stayed in your balance, so you can withdraw them again.",
} as const
