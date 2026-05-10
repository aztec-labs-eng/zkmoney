import { Gas } from "@aztec/stdlib/gas"

// ObsidionFPC gas overhead constants.
// Added to app-only gas estimates to account for the FPC's fee_entrypoint_sponsor_zk execution.
// Calibrated by test/fpc/gasEstimation.test.ts — update values after running calibration.

export const OBSIDION_FPC_OVERHEAD_PRIVATE = new Gas(32, 16000)
export const OBSIDION_FPC_OVERHEAD_PUBLIC = new Gas(0, 0)
export const OBSIDION_FPC_TEARDOWN = new Gas(0, 0)

export function obsidionFpcOverhead(hasPublicCall: boolean): Gas {
  return hasPublicCall ? OBSIDION_FPC_OVERHEAD_PUBLIC : OBSIDION_FPC_OVERHEAD_PRIVATE
}
