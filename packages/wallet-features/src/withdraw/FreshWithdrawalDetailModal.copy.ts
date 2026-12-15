export default {
  label: "Withdrawal details",
  when: "Withdrawal · {when}",
  status: "Status",
  to: "To",
  network: "Network",
  ethereum: "Ethereum",
  legs: { gas: "Network fee ETH", funds: "Money" },
  fundsUnsent:
    "Only the ETH for network fees reached this address. The rest of your money stayed in your balance, so you can withdraw it again.",
} as const
