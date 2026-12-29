export default {
  /** Shown wherever a route's fee cannot be read, so no screen prices a withdrawal it cannot quote. */
  feeUnavailable: "The fee can't be read right now. Check your connection and try again.",
  protocolFee: "Includes a {fee} protocol fee.",
  protocolFeeTo: "Includes a {fee} protocol fee paid to {beneficiary}.",
  loading: "Loading…",
  unavailable: "Estimate unavailable",
  none: "--",
  estimated: "Estimated received:",
  netOfFees:
    "Already net of withdrawal and swap fees. Estimate uses current pool state; the final amount can change before L1 execution.",
} as const
