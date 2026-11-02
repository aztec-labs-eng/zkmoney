export default {
  label: "Deposit",
  back: "Back",
  close: "Close",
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
    network: "Network",
    all: "All {count} networks",
    searchNetworks: "Search networks",
    searchCoins: "Search coins",
    coinsOn: "Coins on {network}",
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
  /** The network and coin over every step after the first. */
  crumb: {
    label: "{coin} on {network}",
    locked: "{network} · {coin}",
    change: "Change network or coin",
  },
  /** The address step's link to the connect step. */
  sendFromWallet: "Or send from a connected wallet",
} as const
