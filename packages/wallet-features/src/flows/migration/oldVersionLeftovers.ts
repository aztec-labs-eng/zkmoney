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
  savings: bigint
  deposited: Record<SavingsAccount, boolean>
  links: bigint
  linkCount: number
}

const CENT = 10n ** 16n

function cents(link: { amountAtomic: bigint; token?: { decimals: number } }): bigint {
  if (!link.token) return 0n
  const unit = 10n ** BigInt(link.token.decimals)
  return (link.amountAtomic * 100n + unit / 2n) / unit
}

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
