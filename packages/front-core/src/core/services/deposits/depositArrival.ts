export const SWEEP_PICKUP_SECONDS = 120
export const SYNC_TICK_SECONDS = 12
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

export function depositArrivalMinutes(seconds: number): number {
  return Math.max(1, Math.ceil(seconds / 60))
}
