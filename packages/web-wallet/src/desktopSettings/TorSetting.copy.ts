export default {
  title: "Tor",
  intro:
    "Optional, and off unless you turn it on. With Tor on, zk.money Desktop sends the wallet's traffic through the Tor network, so the services it talks to do not see your IP address.",
  toggle: "Send the wallet's traffic through Tor",
  changes: [
    "Ethereum RPC: each deposit address, each withdrawal and your Ethereum account get a Tor circuit and a connection of their own, so the RPC provider cannot link them to each other by IP address or connection.",
    "Everything else the wallet loads, the Aztec node among it, goes through Tor on one shared circuit. The node does not see your IP address, but it can still link the requests it gets to each other.",
    "Starting the app waits for Tor to connect, and requests are slower: the wallet waits up to 30 seconds for an Ethereum answer instead of 15.",
  ],
  outside:
    "Not covered: sends from your browser wallet. They open in your default browser, outside Tor, and that wallet's own RPC sees the deposit addresses you fund from it.",
  state: {
    off: "Tor is off.",
    starting: "Tor is on and connecting.",
    connected: "Tor is on and connected.",
    restarting: "Tor is on and reconnecting.",
  },
  pendingOn: "Saving restarts zk.money Desktop with Tor on.",
  pendingOff: "Saving restarts zk.money Desktop with Tor off.",
} as const
