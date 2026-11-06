export default {
  label: "Move details",
  main: "Main Account",
  unknownAmount: "—",
  title: "{from} → {to} · {when}",
  status: "Status",
  statusLabel: {
    failed: "Failed",
    needsRecovery: "Didn't finish",
    done: "Credited",
    /** Proposed. */
    recovered: "Recovered",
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
  /** Proposed: the L1 transaction that sent the funds back. */
  recoveryTx: "Recovery tx",
  /** Proposed. */
  recoveredTo: "Recovered to",
  /** Proposed: the recovery form, for a move whose rail returns funds to an address the user names. */
  recover: {
    note: "The move didn't finish. Send its funds back to an Ethereum address you control.",
    addressLabel: "Recover funds to",
    addressPlaceholder: "0x…",
    invalidAddress: "That isn't a valid Ethereum address",
    checking: "Checking address…",
    blocked: "This address can't be used here. Use a different one.",
    checkFailed:
      "Couldn't verify this address. Check your internet connection or try another address.",
    button: "Recover funds",
    working: "Approve the recovery in your wallet…",
    failed: "Recovery failed",
  },
  /** Proposed: the vault cannot pay the move out until its markets have liquidity. */
  illiquid: "The vault can't pay out right now. The move finishes once it can.",
  /** Proposed: the vault takes no more deposits for now. */
  vaultFull: "The vault isn't taking deposits right now. The move finishes once it does.",
  /** Proposed: the relayer gave the route up; recovery through the executor is ZKM-1897. */
  recoveryUnavailable: "Recovery isn't available yet. Your funds are safe in the move's executor.",
  /** Proposed: the recovery form needs the connected L1 wallet, which the desktop launcher lacks. */
  recoverDesktop: "Open the wallet in a browser with an Ethereum wallet to recover the funds.",
} as const
