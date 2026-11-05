/** Funds an old version still holds that no balance here shows: payment links nobody claimed there. */
import { PaylinkActionEnum } from "@obsidion/core/constants"
import { isOtherRollupLink, paylinkStatusIsUnspent } from "@obsidion/front-core"
import type { FeedItem, PaylinkTransaction } from "@obsidion/front-core"

export interface OldVersionLeftovers {
  /** What unclaimed payment links hold there, in 18-decimal USD. */
  links: bigint
  linkCount: number
}

const CENT = 10n ** 16n

/** `items`: the feed's; `network`: the wallet's. */
export function oldVersionLeftovers(o: {
  items: readonly FeedItem[]
  network: string | undefined
}): OldVersionLeftovers {
  const { network } = o
  const links = o.items.flatMap((item) =>
    item.kind === "tx" &&
    item.tx.status === "success" &&
    item.tx.action === PaylinkActionEnum.PAY &&
    !!item.paylinkStatus &&
    paylinkStatusIsUnspent(item.paylinkStatus) &&
    isOtherRollupLink(item.tx as PaylinkTransaction, network)
      ? [item.tx as PaylinkTransaction]
      : [],
  )
  const linkUsd = links.reduce((sum, row) => {
    const token = row.token
    return sum + BigInt(Math.round((token?.amount ?? 0) * (token?.price || 1) * 100)) * CENT
  }, 0n)
  return { links: linkUsd, linkCount: links.length }
}
