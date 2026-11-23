// Proposed copy for the private relay, pending review.
export default {
  row: "Private relay",
  degraded: "Degraded",
  degradedDetail: "zk.money runs this relay, so zk.money can see your IP address.",
  notice:
    "Privacy degraded: the wallet is using a backup relay that zk.money runs, so zk.money can see your IP address.",
  /** Each pinned relay's display name, by its pin `name`. */
  labels: {
    standin: "zk.money backup relay",
  } as Record<string, string | undefined>,
  direct:
    "A custom address is reached directly, outside the private relay, so its operator sees your IP address.",
  directNode:
    "A custom node is reached directly, outside the private relay, so its operator sees your IP address and can tell which transactions your wallet sends and receives, but not what is in them.",
} as const
