// Proposed copy for the private relay, pending review.
export default {
  row: "Private relay",
  degraded: "Degraded",
  degradedDetail: "Privacy degraded: zk.money runs this relay, so it can see your IP address.",
  notice:
    "Privacy degraded: the wallet is using a backup relay that zk.money runs, so zk.money can see your IP address.",
  noticeAction: "Settings",
  direct:
    "A custom address is reached directly, outside the private relay, so its operator sees your IP address.",
} as const
