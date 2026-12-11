export default {
  /**
   * Each recovery's sheet: its title, what it does, the same for a link the earlier address made,
   * its button and the window row's label.
   */
  actions: {
    reclaim: {
      title: "Reclaim funds",
      explainer:
        "The claim window on this link has closed and nobody claimed it. Reclaim it and the funds come back to your balance. If a claim landed in the final moments, this fails harmlessly and those funds stay with whoever claimed them.",
      // Proposed: the explainer for a paylink the earlier address made, refunded there.
      previous:
        "The claim window on this link has closed and nobody claimed it. You made it before you added your backup passkey, so if you reclaim it, the money goes back to your earlier address. Move it from Account history in Settings. If a claim landed in the final moments, this fails harmlessly and that money stays with whoever claimed it.",
      cta: "Reclaim funds",
      windowLabel: "Claim window closed",
    },
    cancel: {
      title: "Cancel link",
      explainer:
        "Nobody has claimed this link yet. Cancel it and the funds come back to your balance.",
      // Proposed: the explainer for a paylink the earlier address made, refunded there.
      previous:
        "Nobody has claimed this link yet. You made it before you added your backup passkey, so if you cancel it, the money goes back to your earlier address. Move it from Account history in Settings.",
      cta: "Cancel link",
      windowLabel: "Cancellable until",
    },
  },
  close: "Close",
  amount: "Amount",
  linkCreated: "Link created",
} as const
