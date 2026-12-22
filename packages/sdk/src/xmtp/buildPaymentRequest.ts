import { AztecPaymentRequestContentSchema, type AztecPaymentRequestContent } from "./types.js"

export interface BuildPaymentRequestArgs {
  requestId: string
  requesterTag: string
  amountAtomic: string | bigint
  token: {
    address: string
    symbol?: string
    decimals: number
  }
  networkId: string
  note?: string
  expiresAt?: number
  splitShare?: boolean
}

export function buildPaymentRequest(args: BuildPaymentRequestArgs): AztecPaymentRequestContent {
  const amountStr =
    typeof args.amountAtomic === "bigint" ? args.amountAtomic.toString() : args.amountAtomic

  const draft: Record<string, unknown> = {
    kind: "request",
    requestId: args.requestId,
    requesterTag: args.requesterTag,
    amountAtomic: amountStr,
    token: normalizeHex(args.token.address),
    decimals: args.token.decimals,
    networkId: args.networkId,
  }
  if (args.token.symbol) draft.tokenSymbol = args.token.symbol
  if (args.note) draft.note = args.note
  if (args.expiresAt !== undefined) draft.expiresAt = args.expiresAt
  if (args.splitShare) draft.splitShare = true

  return AztecPaymentRequestContentSchema.parse(draft)
}

export interface BuildPaymentRequestDeclinedArgs {
  requestId: string
  networkId: string
}

export function buildPaymentRequestDeclined(
  args: BuildPaymentRequestDeclinedArgs,
): AztecPaymentRequestContent {
  return AztecPaymentRequestContentSchema.parse({
    kind: "request-declined",
    requestId: args.requestId,
    networkId: args.networkId,
  })
}

export interface BuildPaymentRequestPaidAnotherWayArgs {
  requestId: string
  networkId: string
  method: number
}

export function buildPaymentRequestPaidAnotherWay(
  args: BuildPaymentRequestPaidAnotherWayArgs,
): AztecPaymentRequestContent {
  return AztecPaymentRequestContentSchema.parse({
    kind: "request-paid-another-way",
    requestId: args.requestId,
    networkId: args.networkId,
    method: args.method,
  })
}

export interface BuildPaymentRequestDepositAddressArgs {
  requestId: string
  networkId: string
  sipaAddress: string
}

export function buildPaymentRequestDepositAddress(
  args: BuildPaymentRequestDepositAddressArgs,
): AztecPaymentRequestContent {
  return AztecPaymentRequestContentSchema.parse({
    kind: "request-deposit-address",
    requestId: args.requestId,
    networkId: args.networkId,
    sipaAddress: args.sipaAddress,
  })
}

function normalizeHex(input: string): string {
  const lower = input.toLowerCase()
  return lower.startsWith("0x") ? lower : `0x${lower}`
}
