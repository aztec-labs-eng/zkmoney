export default {
  fields: {
    node: {
      label: "Aztec node URL",
      short: "node",
      hints: [
        "How the wallet reads the Aztec Network and sends transactions. Any node serving the same network works.",
        "The node's operator sees your IP address and can tell which transactions your wallet sends and receives, but not what is in them.",
        "Switching starts a fresh sync of your history for this node. Your history on the default node is kept.",
      ],
    },
    sourceNode: {
      label: "Old network node URL",
      short: "old node",
      hints: [
        "Only used to upgrade funds from the old network: how the wallet reads the version being retired. Any node serving that network works.",
        "Switching starts a fresh sync of your history on the old network for this node.",
      ],
    },
    l1Rpc: {
      label: "Ethereum RPC URL",
      short: "RPC",
      hints: [
        "How the wallet reads Ethereum. Any provider's endpoint works, including one you pay for.",
      ],
    },
    enclave: {
      label: "Enclave URL",
      short: "enclave",
      hints: [
        "The Oxide enclave that co-signs your sends and withdrawals. Any registered enclave works.",
      ],
    },
  },
  builtIn: "Leave blank to use the address built into the app",
  configured: "Leave blank to use the address in zk.money's configuration",
  invalidUrl: "Enter a full http(s) URL, with no username or password.",
  invalidEnclave: "Enter the enclave's origin only: no query, fragment or /rpc.",
  keyWithoutNode: "Enter the node URL this key is for.",
  invalidKey: "Enter the key as issued: no spaces, at most 512 characters.",
  refused: "Couldn't save: this browser refused the write.",
  changed: "Another tab changed the endpoints. Close this and open it again to edit them.",
  custom: "Custom {kinds}",
  useDefault: "Use default",
  defaultHost: "Default: {host}",
  apiKey: {
    label: "Aztec node API key",
    placeholder: "Leave blank if your node needs no key",
    withheld: "The saved key was for the previous node, so it is not sent to this one.",
    note: "Only needed if the node above asks for one.",
  },
} as const
