export default {
  on: "Tor is on in zk.money Desktop. Ethereum RPC and Aztec node requests are split into groups, each on a Tor circuit of its own, so these services cannot link them by IP address.",
  off: "Tor is off. Turn it on in zk.money Desktop's Endpoint Settings to hide your IP address from these services.",
  outside:
    "Sends from your browser wallet open in your default browser, outside Tor: that wallet's RPC sees the deposit addresses you fund from it.",
  l1RpcKey: "A personal API key in this URL identifies you to the provider, Tor or not.",
  nodeKey: "This key identifies you to the node's operator, Tor or not.",
} as const
