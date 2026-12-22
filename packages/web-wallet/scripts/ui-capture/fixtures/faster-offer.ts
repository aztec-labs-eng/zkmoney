import type { FasterWithdrawal } from "@obsidion/front-core"

export const CAPTURE_OFFER: FasterWithdrawal = {
  proverTip: 42n * 10n ** 16n,
  standardEtaSeconds: 44 * 60,
  tippedEtaSeconds: 12 * 60,
  worstSpeedupSeconds: 30 * 60,
  measured: true,
}
