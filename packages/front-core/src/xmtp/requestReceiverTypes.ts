import type { AztecPaymentRequestContent } from "@obsidion/sdk"

export interface RequestStoreWrites {
  addIncomingRequest(input: IncomingRequestInput): Promise<{ inserted: boolean; overBudget?: true }>
  decline(requestId: string): Promise<{ applied: boolean }>
  claimPaidAnotherWay(
    requestId: string,
    method: number,
    sentAt: number | undefined,
  ): Promise<{ applied: boolean }>
  setDepositAddress(requestId: string, sipaAddress: string): Promise<{ applied: boolean }>
  findById?(requestId: string): Promise<StoredRequestView | null>
}

export interface StoredRequestView {
  contactTag: string
  direction: "outgoing" | "incoming"
  amountAtomic: string
  tokenAddress?: string
}

export interface RequestTagBindingResolver {
  resolveXmtpBinding(tag: string): Promise<string | null>
}

export interface RequestSenderPolicy {
  admitsRequester(tag: string): Promise<boolean>
}

export interface IncomingRequestInput {
  requestId: string
  requesterTag: string
  amountAtomic: string
  decimals: number
  tokenAddress: string
  tokenSymbol?: string
  networkId: string
  note?: string
  expiresAt?: number
  splitShare?: boolean
  sentAt?: number
}

export interface RequestReceiveInput {
  content: AztecPaymentRequestContent
  senderXmtpAddresses?: readonly string[]
  sentAt?: number
}

export type RequestReceiveStatus =
  | { status: "accepted"; kind: AztecPaymentRequestContent["kind"] }
  | { status: "duplicate" }
  | { status: "ignored"; reason: RequestIgnoreReason }
  | { status: "deferred"; reason: RequestDeferReason }

export type RequestIgnoreReason =
  | "no-matching-request"
  | "sender-binding-mismatch"
  | "sender-not-admitted"
  | "invalid-requester-tag"
  | "over-budget"

export type RequestDeferReason = "store-write-failure" | "binding-resolver-unavailable"
