import type { FasterWithdrawal } from "@obsidion/front-core/headless"
import type { WithdrawalSpeed } from "./withdrawalSpeed"

export const FASTER_DEFAULT_MAX_TIP = 2n * 10n ** 18n
export const FASTER_DEFAULT_MAX_TIP_PERCENT = 10n

export const opensOnFaster = (offer: FasterWithdrawal, amount: bigint) =>
  offer.measured &&
  offer.proverTip <= FASTER_DEFAULT_MAX_TIP &&
  offer.proverTip * 100n <= amount * FASTER_DEFAULT_MAX_TIP_PERCENT

export const selectFasterBlocked = (
  offer: FasterWithdrawal | undefined,
  settled: boolean,
  held: boolean,
  covers: boolean | undefined,
) => !!offer && !settled && !held && covers === false

export const selectSpeedTip = (
  speed: WithdrawalSpeed,
  offer: FasterWithdrawal | undefined,
  settled: boolean,
  blocked = false,
) => (speed === "faster" && offer && !settled && !blocked ? offer.proverTip : 0n)
