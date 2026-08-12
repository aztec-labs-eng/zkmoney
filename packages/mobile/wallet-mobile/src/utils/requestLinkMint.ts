/**
 * requestLinkMint — pure request-link mint: form input → v3 fragment URL + the
 * RequestStorage row + display labels. No React, no native imports; the hook
 * owns Fr.random(), context reads, persistence, and alerts.
 */

import { encodeRequestInline, parseEscrowAmount, type PaymentRequest } from "@obsidion/front-core"

const MS_PER_DAY = 24 * 60 * 60 * 1000
const MS_PER_HOUR = 60 * 60 * 1000
const MS_PER_MIN = 60 * 1000

/** "3 days" / "5 hours" / "5 mins" — coarsest unit that fits, singular below 2. */
export function formatExpiryDuration(ms: number): string {
  if (ms >= MS_PER_DAY) {
    const days = Math.round(ms / MS_PER_DAY)
    return `${days} ${days === 1 ? "day" : "days"}`
  }
  if (ms >= MS_PER_HOUR) {
    const hours = Math.round(ms / MS_PER_HOUR)
    return `${hours} ${hours === 1 ? "hour" : "hours"}`
  }
  const mins = Math.max(1, Math.round(ms / MS_PER_MIN))
  return `${mins} ${mins === 1 ? "min" : "mins"}`
}

export interface MintRequestLinkArgs {
  /** 0x-hex 254-bit field minted by the caller (Fr.random().toString()). */
  requestId: string
  /** Raw registered tag (bare, no @) — non-empty. */
  requesterTag: string
  /** Requester's L2 address. */
  requesterAddress?: string
  /** Requested token's L2 address. */
  tokenAddress: string
  tokenDecimals: number
  networkId: string
  /** Raw form text; blank / non-positive mints an "any amount" link. */
  amountInput: string
  noteInput: string
  durationMs: number
  now: number
}

export interface MintedRequestLink {
  url: string
  row: PaymentRequest
  amountLabel: string
  note?: string
  expiryLabel: string
}

export class RequestLinkMintError extends Error {}

/** Throws RequestLinkMintError on an unparseable non-empty amount; RequestEncodeError on a bad packet. */
export function mintRequestLink(args: MintRequestLinkArgs): MintedRequestLink {
  let human = 0
  let amountAtomic = "0"
  if (args.amountInput.trim()) {
    try {
      const escrow = parseEscrowAmount(args.amountInput, args.tokenDecimals)
      if (escrow.human > 0) {
        human = escrow.human
        amountAtomic = escrow.atomic.toString()
      }
    } catch {
      throw new RequestLinkMintError(`invalid amount: ${args.amountInput}`)
    }
  }
  const note = args.noteInput?.trim() || undefined
  const expiresAt = args.now + args.durationMs

  const fragment = encodeRequestInline({
    requestId: args.requestId,
    requesterTag: args.requesterTag,
    requesterAddress: args.requesterAddress,
    amountAtomic: BigInt(amountAtomic),
    tokenAddress: args.tokenAddress,
    tokenDecimals: args.tokenDecimals,
    tokenSymbol: "BOLD",
    note,
    expiresAt,
    networkId: args.networkId,
  })

  // Outgoing `kind:"link"` row keyed by the same requestId — the join key the
  // fulfilled signal flips. requesterTag/Address are stamped so share re-mints
  // reproduce the original link even after a tag rename.
  const row: PaymentRequest = {
    id: args.requestId,
    contactTag: "",
    amount: human,
    asset: "BOLD",
    direction: "outgoing",
    status: "pending",
    createdAt: args.now,
    kind: "link",
    amountAtomic,
    tokenAddress: args.tokenAddress,
    tokenDecimals: args.tokenDecimals,
    note,
    expiresAt,
    networkId: args.networkId,
    requesterTag: args.requesterTag,
    requesterAddress: args.requesterAddress,
  }

  return {
    url: `https://paylink.zk.money/request#${fragment}`,
    row,
    amountLabel:
      human > 0
        ? `$${human.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`
        : "Any amount",
    note,
    expiryLabel: formatExpiryDuration(args.durationMs),
  }
}
