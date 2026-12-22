import type { PaymentRequest, StoredRequest } from "../../engine/messaging/requests"
import type { ShareState, Split } from "./splitCodec"
import { splitShareRequestId } from "./splitKeys"

export function splitShareRows(
  split: Split,
  index: number,
  seed: Uint8Array,
  networkId: string,
): StoredRequest[] {
  const { token, requester } = split
  return split.shares.map((share, i): StoredRequest => {
    const common: StoredRequest = {
      id: splitShareRequestId(seed, i),
      contactTag: "",
      asset: token.symbol,
      direction: "outgoing",
      status: split.cancelled ? "cancelled" : "pending",
      createdAt: split.createdAt,
      ...(split.note && { note: split.note }),
      tokenAddress: token.address,
      amountAtomic: share.amountAtomic.toString(),
      tokenDecimals: token.decimals,
      networkId,
      requesterTag: requester.tag,
      ...(requester.address && { requesterAddress: requester.address }),
      split: { index, share: i },
      ...(share.state === "paidOutside" && { paidOutside: true }),
    }
    if ("tag" in share.payer) return { ...common, contactTag: share.payer.tag, kind: "contact" }
    return {
      ...common,
      kind: "link",
      ...("open" in share.payer && split.deposit && { sipaAddress: split.deposit.address }),
    }
  })
}

export function splitWithRequestStates(
  split: Split,
  index: number,
  requests: readonly PaymentRequest[],
): Split | undefined {
  const rows = new Map(
    requests.flatMap((r) => (r.split?.index === index ? [[r.split.share, r] as const] : [])),
  )
  let changed = false
  const shares = split.shares.map((share, i) => {
    const row = rows.get(i)
    if (!row || share.state === "paidOutside") return share
    const state: ShareState =
      row.status !== "fulfilled" ? "owed" : row.paidOutside ? "paidOutside" : "paid"
    if (state === share.state) return share
    changed = true
    return { ...share, state }
  })
  return changed ? { ...split, shares } : undefined
}
