export default {
  from: "From",
  txHash: "Tx Hash",
  /** A bridged deposit's send, on the chain it left from, such as Base. */
  originTx: "{chain} Tx Hash",
  /** A bridged deposit's arrival, which lands on Ethereum. */
  bridgeTx: "Ethereum Tx Hash",
  ethereum: "Ethereum",
  // Proposed: a registration's tag price, listed apart from the fee, as the deposit terms name it.
  tagPrice: "Tag price",
} as const
