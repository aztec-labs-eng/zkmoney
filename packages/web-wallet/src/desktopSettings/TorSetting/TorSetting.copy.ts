export default {
  title: "Tor proxy",
  intro:
    "Off unless you turn it on. zk.money Desktop does not include Tor. It connects through a proxy you run on this computer, such as Tor Browser or Tor. With it on, the services the wallet talks to do not see your IP address, and Tor gives each kind of request its own circuit.",
  toggle: "Send the wallet's traffic through this proxy",
  address: "Proxy address",
  addressPlaceholder: "127.0.0.1:9150",
  addressHint:
    "Tor Browser uses 127.0.0.1:9150 while it is open. Tor on its own uses 127.0.0.1:9050.",
  test: "Test",
  testing: "Testing…",
  reachable: "The proxy answered.",
  unreachable: "Nothing answered at this address. Start Tor Browser (or Tor) and test again.",
  noAnswer: "zk.money Desktop did not answer. Restart it and test again.",
  badAddress: "This is not a proxy on this computer. Enter an address such as 127.0.0.1:9150.",
  changes: [
    "Each deposit address, each withdrawal and your Ethereum account reach the Ethereum RPC on a Tor circuit of their own, so the provider cannot link them.",
    "Aztec node requests are split too: each transaction and each counterparty's payment lookups use a circuit of their own, and note lookups are spread over many circuits.",
    "Everything else shares one Tor circuit, including the requests for funds on an old version.",
    "Keep the proxy running while you use the wallet. If it stops, the wallet cannot reach its services until it is back; nothing goes out directly. Requests are slower through Tor.",
  ],
  outside:
    "Not covered: sends from your browser wallet. They open in your default browser, outside Tor, and that wallet's RPC sees the deposit addresses you fund from it.",
  state: {
    off: "Tor is off.",
    connected: "Tor is on and the proxy answers.",
    unreachable: "Tor is on, but the proxy is not answering.",
  },
  pendingOn: "Saving restarts zk.money Desktop with Tor on.",
  pendingOff: "Saving restarts zk.money Desktop with Tor off.",
  pendingProxy: "Saving restarts zk.money Desktop with this proxy.",
} as const
