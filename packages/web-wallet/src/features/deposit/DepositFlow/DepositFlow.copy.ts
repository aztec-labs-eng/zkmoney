export default {
  label: "Deposit",
  back: "Back",
  close: "Close",
  select: {
    title: "Deposit funds",
    subtitle: "Where are you depositing from?",
    network: "Which network?",
    coin: "Which coin are you sending?",
    coinDetail: "{name} · {network}",
    noteL1:
      "Send {coin} to a one-time address from any exchange, or from a wallet you connect. It arrives as {settlement} in your private balance.",
    noteBridge: "Connect the wallet holding your {coin} on {network} to bridge.",
    continue: "Continue",
  },
  networkDetail: {
    l1: "One-time address · no bridge",
    bridge: "Bridge in · ~{minutes} min",
  },
  networkPicker: {
    title: "Select origin chain",
    search: "Search chains",
  },
  coinPicker: {
    title: "Select token",
    search: "Search tokens",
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
  connect: {
    title: "Connect a wallet",
    subtitle: "The wallet holding your {coin} on {network}.",
    connected: "Connected",
    saved: "Your wallets",
    another: "Another wallet",
    walletFallback: "Wallet",
  },
  /** The network and coin over every step after the first. */
  crumb: {
    label: "{coin} on {network}",
    locked: "{network} · {coin}",
    menu: "Change network or coin",
    network: "Network",
    coin: "Coin",
    address: "Address",
    bridge: "Bridge",
  },
  /** The address step's link to the connect step. */
  sendFromWallet: "Or send from a connected wallet",
} as const
