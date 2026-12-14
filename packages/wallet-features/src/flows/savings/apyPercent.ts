import { RATE_SCALE } from "@obsidion/front-core/headless"

/** A tenth of a percent at `RATE_SCALE`. */
const TENTH_PERCENT = RATE_SCALE / 1000n

/** `5.5%` from a yearly rate at `RATE_SCALE`, to the nearest tenth. */
export function apyPercent(rate: bigint): string {
  const tenths = (rate + TENTH_PERCENT / 2n) / TENTH_PERCENT
  return `${tenths / 10n}.${tenths % 10n}%`
}
