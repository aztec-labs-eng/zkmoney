/** Taking back a paylink's funds, in the web wallet's words for its cancel and its reclaim. */
export const copy = {
  /** On the detail sheet, and on the confirm step's button. */
  action: { cancel: "Cancel link", reclaim: "Reclaim funds" },
  explainer: {
    cancel: "Nobody has claimed this link yet. Cancel it and the funds come back to your balance.",
    reclaim:
      "The claim window on this link has closed and nobody claimed it. Reclaim it and the funds come back to your balance. If a claim landed in the final moments, this fails harmlessly and those funds stay with whoever claimed them.",
  },
  row: {
    amount: "Amount",
    created: "Link created",
    window: { cancel: "Cancel by", reclaim: "Claim window closed" },
  },
  /** The link's badge once the node has the take-back, in front-core's words, until the page shows it. */
  status: { cancel: "Cancelling", reclaim: "Reclaiming" },
  /** Under the rows while the funds come back. */
  sent: "The funds are on their way back to your balance.",
  /** Why the chain refused it. Nothing was sent. */
  refused: {
    claimed: "This paylink has already been claimed or refunded.",
    windowClosed: {
      cancel:
        "The time to cancel ran out before this went through. The funds stay in the link, and you can reclaim them once it expires.",
      reclaim: "This paylink can't be reclaimed yet. The funds stay in the link.",
    },
  },
}
