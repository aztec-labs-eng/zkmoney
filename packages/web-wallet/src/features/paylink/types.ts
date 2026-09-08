export type LinkStatus = "unclaimed" | "claimed"

export type CreateStage = "building" | "proving" | "submitting"

export type LinkFlavor = "direct" | "email" | "split"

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
  /** Unix seconds the claim window opens (`from_claimable`). From the escrow note or this device's create row. */
  claimableFrom?: number
  /** L2 tx that funded the escrow. Known once the create lands; a link minted before that carries none. */
  txHash?: string
  /** Creator's memo, read from the escrow note (signed-in view) or set on create. */
  memo?: string
}
