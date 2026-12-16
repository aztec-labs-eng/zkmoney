export default {
  from: "From",
  txHash: "Deposit tx",
  /** A bridged deposit's send, on the chain it left from, such as Base. */
  originTx: "{chain} tx",
  /** A bridged deposit's arrival, which lands on Ethereum. */
  bridgeTx: "Ethereum tx",
  sweepTx: "Add to balance tx",
  recoveryTx: "Recovery tx",
  ethereum: "Ethereum",
  // Proposed: a registration's tag price, listed apart from the fee, as the deposit terms name it.
  tagPrice: "Tag price",
} as const
