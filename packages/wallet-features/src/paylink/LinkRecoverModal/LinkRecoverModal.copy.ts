export default {
  /** Each recovery's sheet: its title, what it does, its button and the window row's label. */
  actions: {
    reclaim: {
      title: "Reclaim funds",
      explainer:
        "The claim window on this link has closed and nobody claimed it. Reclaim it and the funds come back to your balance. If a claim landed in the final moments, this fails harmlessly and those funds stay with whoever claimed them.",
      cta: "Reclaim funds",
      windowLabel: "Claim window closed",
    },
    cancel: {
      title: "Cancel link",
      explainer:
        "Nobody has claimed this link yet. Cancel it and the funds come back to your balance.",
      cta: "Cancel link",
      windowLabel: "Cancellable until",
    },
  },
  // Proposed: a paylink the earlier address made, refunded there.
  previous:
    "You made this paylink before you added your backup passkey, so the money goes back to your earlier address. Move it from Account history in Settings.",
  close: "Close",
  amount: "Amount",
  linkCreated: "Link created",
} as const
