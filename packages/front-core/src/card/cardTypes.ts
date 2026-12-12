/**
 * The wire types of the Card System's two HTTP services the wallet calls: the Card API and the Co-signer
 * (`impl-notes/briefs/services.md` §8-9 of the card repo). Amounts are decimal strings of token base units
 * (18 decimals, 1 US cent = 10^16). Fields and keys are 0x-hex strings. Times are Unix seconds, except
 * provider times, which are milliseconds.
 */

/** A secp256k1 signature in the limbs Noir takes, each a decimal string. */
export interface WireSignature {
  r_hi: string
  r_lo: string
  s_hi: string
  s_lo: string
}

/** A secp256k1 public key as `x || y`: 0x-hex of 64 bytes. */
export type WirePublicKey = string

export interface SessionChallenge {
  challenge: string
}

export interface SessionRequest {
  challenge: string
  /** The Vault the session is for. */
  vault: string
  /** The account that deployed the Vault: the controller the Vault Manager checks against `Controller.current`. */
  account: string
  recoveryPublicKey: WirePublicKey
  /** Over `sessionMessage(challenge, vault)`. */
  signature: WireSignature
  /** The Vault secret key, RSA-OAEP encrypted to the Vault Manager key (base64). */
  encryptedVaultKey: string
}

export interface SessionResponse {
  token: string
  /** Unix seconds. */
  expiresAt: number
}

export interface ApplicationRequest {
  /** KYC fields, encrypted to the provider (base64 ciphertext). */
  encryptedKyc: string
  /** The zkPassport proof, or an empty string where the KYC verifier is a stub. */
  kycProof: string
  termsAcceptedAt: number
  /** Device evidence the provider asks for. */
  device: { userAgent: string; language: string }
  /** The hash of the body above, as a Field. */
  applicationHash: string
  /** The recovery key's signature over `applicationMessage(applicationHash)`. */
  signature: WireSignature
}

export type ApplicationStatus = "pending" | "approved" | "declined" | "needs_info"

export interface ApplicationView {
  status: ApplicationStatus
  /** The provider's reason in plain text, when it declined or asks for more. */
  reason?: string
  updatedAt: number
}

export type CardStatus = "active" | "locked" | "frozen" | "cancelled"

export interface CardView {
  cardId: string
  /** The Field the Vault names the card by, 0x-hex. */
  cardHash: string
  status: CardStatus
  /** True when the user locked the card. A provider freeze shows as `frozen`. */
  userLocked: boolean
  last4: string
  /** Set when a replacement card exists. */
  replacedBy?: string
  /** True once the Vault holds the card (its Card note is synced). */
  registered: boolean
  createdAt: number
}

export interface CardDetailsRequest {
  /** The AES key, RSA-OAEP encrypted to the provider key (base64). */
  encryptedKey: string
}

export interface EncryptedValue {
  iv: string
  data: string
}

export interface CardDetailsResponse {
  encryptedPan: EncryptedValue
  encryptedCvc: EncryptedValue
  expiryMonth: number
  expiryYear: number
  name: string
}

export interface CardDetailsKey {
  /** The provider's RSA public key, SPKI DER, base64. */
  publicKey: string
}

export type CardTransactionStatus = "pending" | "settled" | "declined" | "reversed" | "refunded"

export interface HistoryItem {
  id: string
  cardId: string
  status: CardTransactionStatus
  /** Token base units. Negative for a credit. */
  amount: string
  merchant: string
  /** Unix milliseconds. */
  at: number
  /** The decline reason code (`insufficient_funds`, `cap_txn`, ...), when declined. */
  declineReason?: string
  /** True while the Vault owes part of this payment (a shortfall). */
  shortfall?: string
}

export interface HistoryResponse {
  items: HistoryItem[]
}

export type HeldReason =
  | "open_authorizations"
  | "unconfirmed_deposits"
  | "pending_exit"
  | "recent_card_activity"
  | "shortfall"

export interface VaultBalanceView {
  /** Final tokens in the Vault. */
  tokens: string
  credit: string
  /** The part a fast withdrawal can take now. */
  withdrawable: string
  /** Each reason that holds funds, with its amount. */
  held: { reason: HeldReason; amount: string }[]
  caps: {
    perTxn: string
    perDay: string
    pending?: { perTxn: string; perDay: string; appliesAt: number }
  }
  shortfall: string
  /** The Authorizer's last view of the Vault. Unix seconds. */
  syncedAt: number
}

export interface WithdrawalRequest {
  vault: string
  amount: string
}

/** The Co-signer's answer. `nonce` is the key of its `withdrawals` row. */
export interface WithdrawalCoSignature {
  nonce: string
  at: number
  expiry: number
  signerPublicKey: WirePublicKey
  signature: WireSignature
}

export interface CardCoSignRequest {
  vault: string
  cardId: string
}

export interface CardCoSignature {
  at: number
  expiry: number
  signerPublicKey: WirePublicKey
  signature: WireSignature
}
