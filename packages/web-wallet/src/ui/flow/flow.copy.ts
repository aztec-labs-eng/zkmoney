export default {
  back: "Back",
  close: "Close",
  /** The note under an amount view's To field, then its figure before any quote. */
  fee: "Fee",
  feeZero: "$0",
  walletPill: "{wallet} · {address}",
  /** After a chain stack's last icon, the chains it leaves out. */
  moreNetwork: "+ 1 network",
  moreNetworks: "+ {count} networks",
  picker: {
    networks: "Networks · {count}",
    searchNetworks: "Search networks",
    searchCoins: "Search tokens",
    coinsOn: "Tokens on {network} · {count}",
  },
  /** The network and coin over every step after the first. */
  crumb: {
    label: "{coin} on {network}",
    locked: "{network} · {coin}",
    change: "Change network or coin",
  },
} as const
