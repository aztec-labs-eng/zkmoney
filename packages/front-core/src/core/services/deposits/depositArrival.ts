/**
 * How long a spotted deposit takes to credit the private balance. The wallet requests its sweep, a
 * relayer runs it on L1, the next slot's block takes in the portal's message, and the wallet's sync
 * tick proves and sends the claim, which mines in the next checkpoint.
 */

/**
 * From a balance seen to its sweep landed: the request's proof and L2 block, then the relayer's
 * pickup and one L1 block. It bounds a release's pickup, whose burn requested it.
 */
export const SWEEP_PICKUP_SECONDS = 120
/** The wallet's fast-lane sync tick, which sees the message ready. */
export const SYNC_TICK_SECONDS = 12
/** Proving the claim in the browser. */
export const CLAIM_PROOF_SECONDS = 60

export function depositArrivalSeconds(input: {
  nowSeconds: number
  l1GenesisTime: number
  slotDuration: number
  sweepSeconds?: number
  syncTickSeconds?: number
  claimProofSeconds?: number
}): number {
  const {
    nowSeconds,
    l1GenesisTime,
    slotDuration,
    sweepSeconds = SWEEP_PICKUP_SECONDS,
    syncTickSeconds = SYNC_TICK_SECONDS,
    claimProofSeconds = CLAIM_PROOF_SECONDS,
  } = input
  const sweepAt = nowSeconds + sweepSeconds
  const slotAtSweep = Math.floor((sweepAt - l1GenesisTime) / slotDuration)
  const availableAt = l1GenesisTime + (slotAtSweep + 1) * slotDuration
  const creditedAt = availableAt + syncTickSeconds + claimProofSeconds + slotDuration
  return Math.max(0, creditedAt - nowSeconds)
}

/** Whole minutes for copy, never below one. */
export function depositArrivalMinutes(seconds: number): number {
  return Math.max(1, Math.ceil(seconds / 60))
}
