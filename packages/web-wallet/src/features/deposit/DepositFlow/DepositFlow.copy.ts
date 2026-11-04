export default {
  label: "Deposit",
  select: {
    title: "Deposit funds",
    subtitle: "Where are you depositing from?",
    from: "Deposit from",
    noteL1:
      "Send {coin} to a one-time address from any exchange, or from a wallet you connect. It arrives as {settlement} in your private balance.",
    noteBridge: "Connect the wallet holding your {coin} on {network} to bridge.",
    continue: "Continue",
  },
  networkDetail: {
    l1: "One-time address · no bridge",
    bridge: "Bridge in · ~{minutes} min",
  },
  picker: {
    title: "Deposit from",
  },
  method: {
    title: "How are you sending it?",
    subtitle: "{coin} on {network}",
    address: "Deposit address",
    addressDetail: "Send from any exchange or wallet",
    addressL1Only: "Ethereum only",
    wallet: "Connect wallet",
    walletDetail: "Send from a wallet you connect",
  },
} as const
