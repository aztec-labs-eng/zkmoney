export default {
  /** Each recovery's sheet: its title, what it does, its button and the window row's label. */
  actions: {
    reclaim: {
      title: "Reclaim money",
      explainer:
        "The claim window on this link has closed and nobody claimed it. Reclaim it and the money comes back to your balance. If someone claimed it in the final moments, nothing happens and the money stays with them.",
      cta: "Reclaim money",
      windowLabel: "Claim window closed",
    },
    cancel: {
      title: "Cancel link",
      explainer:
        "Nobody has claimed this link yet. Cancel it and the money comes back to your balance.",
      cta: "Cancel link",
      windowLabel: "Cancellable until",
    },
  },
  close: "Close",
  amount: "Amount",
  linkCreated: "Link created",
} as const
