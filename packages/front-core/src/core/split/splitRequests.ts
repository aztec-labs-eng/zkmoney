/**
 * A split bill's shares as the requester's outgoing requests, and the share states those requests
 * give back. Every device of the requester derives the same rows from the split and its key, so a
 * new device that reads the split back holds the same requests.
 */
import { formatUnits } from "viem"
import type { PaymentRequest, StoredRequest } from "../../engine/messaging/requests"
import type { ShareState, Split } from "./splitCodec"
import { splitShareRequestId } from "./splitKeys"

/**
 * The outgoing request share `i` of split `index` goes by. A tag's is a contact request, which its
 * payer gets in their wallet. A name's and an open place's are paid from the split's link, and an
 * open place's deposit address is the split's own.
 */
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
      amount: Number(formatUnits(share.amountAtomic, token.decimals)),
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

/**
 * Split `index` with each share in the state its request reads, or undefined when every share
 * already reads so. A request the requester confirmed reads paid another way; any other paid
 * request reads paid. A share paid another way stays so: nothing undoes a confirm, so a request read
 * before this device took another device's confirm never turns the share back to owed.
 */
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
