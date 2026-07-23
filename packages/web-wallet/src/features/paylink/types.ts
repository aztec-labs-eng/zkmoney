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
