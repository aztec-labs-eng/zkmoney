import type { FasterWithdrawal } from "@obsidion/front-core/headless"

/** What prices a Fast release: L1 at 0.2 gwei, and a latency tip of 12 AZTEC. */
export const FAST_RELEASE: Pick<FasterWithdrawal, "relay" | "latencyTip"> = {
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
