export default {
  title: "Adding your backup",
  lead: "Keep zk.money open until it's done. If you close it, we'll carry on next time you open it.",
  // B9: the pay's approval also authorized the move.
  automatic:
    "You’re done approving. Keep zk.money open until it’s done. If you close it, we’ll carry on next time you open it.",
  // Placeholder, pending its own copy: the pay's approval covered only part of the move, so more
  // approvals follow. It repeats `lead` until then.
  partlyApproved:
    "Keep zk.money open until it's done. If you close it, we'll carry on next time you open it.",
  landing: "Your payment is on its way",
  left: "About {minutes} min left",
  // Past the estimate, before the add counts as delayed.
  almost: "Almost done",
} as const
