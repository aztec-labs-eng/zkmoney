export type LinkStatus = "unclaimed" | "claimed"

export type CreateStage = "building" | "signing" | "proving" | "submitting"

export interface PaymentLink {
  id: string
  url: string
  /** The self-contained reconstruction payload (base64url CBOR, rides the URL fragment). */
  fragment: string
  /** Display amount, zkUSD. */
  amount: string
  status: LinkStatus
  createdAt: number
}

/**
 * The DIRECT-paylink rail: ClaimFPC-sponsored creation and claiming of
 * per-link escrows, links self-contained in the URL fragment. Implemented by
 * `RealPaylinkGateway` against the sandbox stack.
 */
export interface PaylinkGateway {
  create(amount: string, onStage: (stage: CreateStage) => void): Promise<PaymentLink>
  /** Decode a link fragment and read its on-chain status (claimed = note nullified). */
  view(fragment: string): Promise<PaymentLink>
  /** Sponsored claim, paying out to the active account. */
  claim(fragment: string, onStage: (stage: CreateStage) => void): Promise<void>
}
