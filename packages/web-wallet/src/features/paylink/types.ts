export type LinkStatus = "unclaimed" | "claimed"

export type CreateStage = "building" | "proving" | "submitting"

export type LinkFlavor = "direct" | "email"

export interface PaymentLink {
  /** Create tx — set on a link this device just created. */
  txHash?: string
  url: string
  /** The self-contained reconstruction payload (base64url CBOR, rides the URL fragment). */
  fragment: string
  /** Display amount, zkUSD. */
  amount: string
  status: LinkStatus
  flavor: LinkFlavor
  /** Email the claim is locked to (email flavor only; display hint from the fragment). */
  email?: string
  /** Unix seconds the claim window opens (`from_claimable`). From the escrow note or this device's create row. */
  claimableFrom?: number
}
