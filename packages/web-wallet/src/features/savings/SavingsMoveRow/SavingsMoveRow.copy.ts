export default {
  counterparty: {
    main: { in: "To Savings", out: "From Savings" },
    savings: { in: "From Main Account", out: "To Main Account" },
  },
  route: { in: "Main Account → Savings", out: "Savings → Main Account" },
  stranded: "Needs recovery",
  // Proposed copy for what a delayed move waits on, pending review.
  delay: {
    vaultFull: "Waiting for room in the vault",
    illiquidVault: "Waiting for the vault to free funds",
    relayerDropped: "Taking longer than usual",
  },
  noFigure: "—",
  open: "Open move details",
} as const
