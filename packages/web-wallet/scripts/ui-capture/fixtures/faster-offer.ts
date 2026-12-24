import type { FasterWithdrawal } from "@obsidion/front-core"

/** The faster option every capture offers: a 0.42 DAI tip that saves half an hour. */
export const CAPTURE_OFFER: FasterWithdrawal = {
  proverTip: 42n * 10n ** 16n,
  standardEtaSeconds: 44 * 60,
  tippedEtaSeconds: 12 * 60,
  worstSpeedupSeconds: 30 * 60,
  measured: true,
  relay: {
    inputs: {
      baseFee: 200_000_000n,
      priorityFee: 10_000_000n,
      claimBaseFee: 100_000_000n,
      ethPerFeeAsset: 5_000_000n,
    },
    chainNow: 1_800_000_000n,
  },
  latencyTip: 12n * 10n ** 18n,
}
