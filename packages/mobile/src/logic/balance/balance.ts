import type { EngineBalance } from "@obsidion/mobile-engine/protocol"
import { dollars } from "../amount/amount.ts"

/** Main's figure as the Wallet hero shows it, and what the page says of it. */
export interface HeroBalance {
  /** `$1,234.56`; absent while no figure may show. */
  figure?: string
  /** A deposit the chain holds may be missing from the figure. */
  incomplete: boolean
  /** The boot sync runs: the figure can only climb. */
  syncing: boolean
  /** How much of the boot sync is done, as a whole percent; null while unknown. */
  percent: number | null
  /** The figure is an earlier launch's, which no read has confirmed yet. */
  updating: boolean
  /** Funds on their way, which the figure counts. */
  arriving?: string
}

export function heroBalance(balance: EngineBalance | undefined): HeroBalance {
  if (!balance) return { incomplete: false, syncing: false, percent: null, updating: false }
  const { atomic, decimals, progress, arriving } = balance
  return {
    figure: dollars(atomic, decimals),
    incomplete: !balance.complete,
    syncing: balance.syncing,
    // Rounded, as the web wallet's pill shows it.
    percent: progress === null ? null : Math.round(progress * 100),
    updating: balance.updating,
    ...(arriving && { arriving: dollars(arriving.atomic, arriving.decimals) }),
  }
}
