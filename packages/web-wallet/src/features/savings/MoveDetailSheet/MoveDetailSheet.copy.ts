export default {
  label: "Move details",
  main: "Main Account",
  savings: "Savings",
  invest: "Invest",
  unknownAmount: "—",
  title: "{from} → {to} · {when}",
  status: "Status",
  statusLabel: {
    failed: "Failed",
    needsRecovery: "Didn't finish",
    done: "Credited",
  },
  /** Proposed: the vault the move goes into or comes out of. */
  position: "Position",
  /** Proposed: a held position the profile does not list has no name of its own. */
  unnamed: "Other position",
  from: "From",
  to: "To",
  amountMoved: "Amount moved",
  fee: "L1 fee",
  feeValue: "-{fee}",
  completed: "Completed",
  aztecTx: "Aztec tx",
  releaseTx: "Release tx",
  /** Proposed. */
  depositTx: "Deposit tx",
  /** Proposed: the vault cannot pay the move out until its markets have liquidity. */
  illiquid: "The vault can't pay out right now. The move finishes once it can.",
  /** Proposed: the vault takes no more deposits for now. */
  vaultFull: "The vault isn't taking deposits right now. The move finishes once it does.",
  /** Proposed. */
  recover: "Recover funds",
  /** Proposed: recovery is wired but oxide has no client for it yet. */
  recoveryUnavailable: "Recovery isn't available yet. Your funds are safe in the move's executor.",
} as const
