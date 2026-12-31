/** A relay request as its sender's record tracks it. */
export interface TrackedRelay {
  /** Its key on the `RelayExecutor`. */
  requestId: `0x${string}`
  /** The L1 time after which no relayer can run it, in seconds. */
  deadline: number
  /** The requests of the same call that went unrun before it. */
  attempt: number
}
