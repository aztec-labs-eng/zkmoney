/** A paylink row's name, by which link it shows, and its status pill, by where the link stands. */
export default {
  kind: {
    link: "Paylink",
    sent: "Sent via paylink",
    received: "Received via paylink",
  },
  state: {
    pending: "Pending",
    failed: "Failed",
    cancelling: "Cancelling",
    reclaiming: "Reclaiming",
    cancelled: "Cancelled",
    reclaimed: "Reclaimed",
    awaitingClaim: "Unclaimed",
    claimed: "Claimed",
    refunded: "Refunded",
    migrated: "Migrated",
    expired: "Expired",
  },
} as const
