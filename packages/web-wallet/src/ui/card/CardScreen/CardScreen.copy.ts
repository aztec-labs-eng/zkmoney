// Words of the card screens that only the web draws; the flows' words live in wallet-features.
export default {
  navLabel: "Card",
  wait: { hours: "{n} h", minutes: "{n} min", soon: "under a minute" },
  statusLocked: "Locked",
  statusSystemLocked: "Locked by the card service",
  statusRegistering: "Adding to your Vault",
  ownerMismatch: "This card's Vault belongs to an earlier version of your account.",
  noHistory: "No purchases yet.",
} as const
