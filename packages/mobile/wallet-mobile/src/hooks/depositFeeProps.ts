import { formatUnits } from "viem"

/**
 * Deposit-screen fee props derived from the on-chain deposit fee floor.
 * `depositFee` is a decimal display string (e.g. "0.25"); `feeReady` gates the
 * SwiftUI fee display (net breakdown / fee row) so it stays hidden until the
 * fee is known.
 */
export function depositFeeProps(
  feeFloor: bigint | null,
  decimals: number,
): { depositFee: string; feeReady: boolean } {
  return {
    depositFee: feeFloor != null ? formatUnits(feeFloor, decimals) : "",
    feeReady: feeFloor != null,
  }
}
