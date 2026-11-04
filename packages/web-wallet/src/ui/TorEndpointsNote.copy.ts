export default {
  on: "Tor is on in zk.money Desktop. Ethereum RPC requests about each deposit address, each withdrawal and your Ethereum account go out on Tor circuits of their own. Everything else, the Aztec node among it, goes through Tor on one shared circuit.",
  off: "Tor is off. Turn it on in zk.money Desktop's Endpoint Settings to hide your IP address from these services.",
  outside:
    "Sends from your browser wallet open in your default browser, outside Tor: that wallet's own RPC sees the deposit addresses you fund from it.",
  l1RpcKey:
    "A personal API key in this URL identifies you to the provider on every request, Tor or not.",
  nodeKey: "This key identifies you to the node's operator on every request, Tor or not.",
} as const
