import { formatUnits } from "viem"
import type { LinkKey } from "@obsidion/sdk"
import type { StoredRequest } from "../../engine/requests"
import type { Split } from "./splitCodec"
import { splitShareRequestId } from "./splitKeys"

/** How long a share's link stays payable. */
export const SPLIT_SHARE_LIFETIME_MS = 30 * 86_400_000

/** What every share's request names besides the split itself. */
export interface SplitRequestContext {
  /** Bare. */
  requesterTag: string
  requesterAddress?: string
  networkId: string
  /** The account's pay-details seed as 0x-hex: a share's link shows the split's ways under it. */
  payDetailsSeed?: string
}

/**
 * The outgoing request each share of split `index` goes by. A tag's is announced to that contact;
 * a name's is a link that shows the split's ways to get paid. Each id comes from the split's key, so
 * every device of the requester names the same requests.
 */
export function splitShareRows(
  split: Split & { index: number },
  key: LinkKey,
  ctx: SplitRequestContext,
): StoredRequest[] {
  const { token } = split
  const note = split.note || undefined
  return split.shares.map((share, i): StoredRequest => {
    const common = {
      id: splitShareRequestId(key, i),
      amount: Number(formatUnits(share.amountAtomic, token.decimals)),
      asset: token.symbol,
      direction: "outgoing" as const,
      status: "pending" as const,
      createdAt: split.createdAt,
      note,
      tokenAddress: token.address,
      amountAtomic: share.amountAtomic.toString(),
      tokenDecimals: token.decimals,
      networkId: ctx.networkId,
      requesterTag: ctx.requesterTag,
      split: { index: split.index, share: i },
      ...(share.paidOutside && { paidOutside: true }),
    }
    if ("tag" in share.payer) return { ...common, contactTag: share.payer.tag, kind: "contact" }
    return {
      ...common,
      contactTag: "",
      kind: "link",
      payerName: share.payer.name,
      expiresAt: split.createdAt + SPLIT_SHARE_LIFETIME_MS,
      ...(ctx.requesterAddress !== undefined && { requesterAddress: ctx.requesterAddress }),
      ...(ctx.payDetailsSeed &&
        split.ways.length > 0 && { payDetails: { seed: ctx.payDetailsSeed, methods: split.ways } }),
    }
  })
}
