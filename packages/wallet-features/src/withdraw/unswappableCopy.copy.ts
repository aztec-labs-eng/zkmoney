export default {
  withGasShare: "{output} and ETH",
  payoutBelowMinimum:
    "The payout in {output} can't complete right now: a price moved past this withdrawal's minimum. You can take this withdrawal as DAI instead, sent to an Ethereum address of your choice, or wait for the price to return.",
  refundRecoverable:
    "The move to {chain} couldn't complete and returned the {held} to the escrow. The {held} is safe in the escrow. You can recover it by sending it to an Ethereum address of your choice.",
  refundUnrecoverable:
    "The move to {chain} couldn't complete and returned the {held} to the escrow. The {held} is safe in the escrow, but recovering it needs details this wallet didn't store.",
} as const
