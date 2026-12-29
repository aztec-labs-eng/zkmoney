/**
 * Funds an old version still holds that no balance here shows: a Savings move that version closed
 * before it finished, and a payment link nobody claimed there.
 */
import {
  isOtherRollupLink,
  isStrandedMove,
  paylinkStatusIsUnspent,
  savingsMoveDestination,
  savingsMoveFigure,
  type FeedItem,
  type HoldingPrice,
  type MoveRecord,
  type SavingsAccount,
} from "@obsidion/front-core/headless"

export interface OldVersionLeftovers {
  /** What stranded Savings moves left there, in 18-decimal USD. */
  savings: bigint
  /** Whether some of those moves reached their destination's old portal, where Withdraw can refund them. */
  deposited: Record<SavingsAccount, boolean>
  /** What unclaimed payment links hold there, in 18-decimal USD. */
  links: bigint
  linkCount: number
}

const CENT = 10n ** 16n

/** A link's funds in whole cents: the wallet token is USD-pegged. A link with no token holds none. */
function cents(link: { amountAtomic: bigint; token?: { decimals: number } }): bigint {
  if (!link.token) return 0n
  const unit = 10n ** BigInt(link.token.decimals)
  return (link.amountAtomic * 100n + unit / 2n) / unit
}

/**
 * `moves`: every Savings move; `items`: the feed's; `price`: a move's own holding's;
 * `network`: the wallet's.
 */
export function oldVersionLeftovers(o: {
  moves: readonly MoveRecord[]
  items: readonly FeedItem[]
  price(holdingId: string): HoldingPrice | undefined
  network: string | undefined
}): OldVersionLeftovers {
  let savings = 0n
  const deposited = { main: false, savings: false }
  for (const move of o.moves) {
    if (!isStrandedMove(move)) continue
    // What the destination holds, not what left the source with its fees.
    const destination = savingsMoveDestination(move)
    const price = o.price(move.holdingId)
    savings +=
      savingsMoveFigure(move, destination, price) ?? savingsMoveFigure(move, "main", price) ?? 0n
    deposited[destination] ||= !!move.deposit
  }
  const { network } = o
  const links = o.items.flatMap((item) =>
    item.kind === "link" &&
    item.funding === "settled" &&
    paylinkStatusIsUnspent(item.paylinkStatus) &&
    isOtherRollupLink(item.link, network)
      ? [item.link]
      : [],
  )
  const linkUsd = links.reduce((sum, link) => sum + cents(link) * CENT, 0n)
  return { savings, deposited, links: linkUsd, linkCount: links.length }
}
