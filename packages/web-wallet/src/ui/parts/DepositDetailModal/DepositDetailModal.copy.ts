export default {
  from: "From",
  txHash: "Deposit Tx",
  /** A bridged deposit's send, on the chain it left from, such as Base. */
  originTx: "{chain} Tx",
  /** A bridged deposit's arrival, which lands on Ethereum. */
  bridgeTx: "Ethereum Tx",
  sweepTx: "Add to balance Tx",
  recoveryTx: "Recovery Tx",
  ethereum: "Ethereum",
  // Proposed: a registration's tag price, listed apart from the fee, as the deposit terms name it.
  tagPrice: "Tag price",
} as const
