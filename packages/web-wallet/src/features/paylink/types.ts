export type LinkStatus = "unclaimed" | "claimed"

export type CreateStage = "building" | "proving" | "submitting"

export type LinkFlavor = "direct" | "email" | "split" | "group"

export interface PaymentLink {
  url: string
  /** The self-contained reconstruction payload (base64url CBOR, rides the URL fragment). */
  fragment: string
  /** Display amount, zkUSD. */
  amount: string
  status: LinkStatus
  flavor: LinkFlavor
  /** Email the claim is locked to (email flavor only; display hint from the fragment). */
  email?: string
  /** L2 tx that funded the escrow — set on create, carried in the fragment. */
  txHash?: string
}
