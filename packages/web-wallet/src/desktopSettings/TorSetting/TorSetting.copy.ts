export default {
  title: "Tor",
  intro:
    "Off unless you turn it on. With Tor on, the services the wallet talks to do not see your IP address.",
  toggle: "Send the wallet's traffic through Tor",
  changes: [
    "Each deposit address, each withdrawal and your Ethereum account reach the Ethereum RPC on a Tor circuit of their own, so the provider cannot link them.",
    "Aztec node requests are split the same way: each transaction, the lookups for each counterparty's payments and each batch of note lookups use a circuit of their own.",
    "Everything else shares one Tor circuit.",
    "The app waits for Tor at startup, and requests are slower.",
  ],
  outside:
    "Not covered: sends from your browser wallet. They open in your default browser, outside Tor, and that wallet's RPC sees the deposit addresses you fund from it.",
  state: {
    off: "Tor is off.",
    starting: "Tor is on and connecting.",
    connected: "Tor is on and connected.",
    restarting: "Tor is on and reconnecting.",
  },
  pendingOn: "Saving restarts zk.money Desktop with Tor on.",
  pendingOff: "Saving restarts zk.money Desktop with Tor off.",
} as const
