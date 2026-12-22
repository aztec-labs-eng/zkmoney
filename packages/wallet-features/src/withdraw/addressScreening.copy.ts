/** What screening says of an address, in the withdraw flow and on the address's privacy card. */
export default {
  blocked: "This address can't receive withdrawals.",
  /** Screening or an address read did not answer. */
  unreachable:
    "Couldn't verify this address. Check your internet connection or try another address.",
} as const
