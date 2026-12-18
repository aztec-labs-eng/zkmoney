import type { FasterWithdrawal } from "@obsidion/front-core"

/** The faster option every capture offers: a 0.42 DAI tip that saves half an hour. */
export const CAPTURE_OFFER: FasterWithdrawal = {
  proverTip: 42n * 10n ** 16n,
  standardEtaSeconds: 44 * 60,
  tippedEtaSeconds: 12 * 60,
  worstSpeedupSeconds: 30 * 60,
  measured: true,
}

/** The faster option of a withdrawal as ETH: a 0.01 ETH tip, the least the tip rounds up to. */
export const CAPTURE_ETH_OFFER: FasterWithdrawal = { ...CAPTURE_OFFER, proverTip: 10n ** 16n }
