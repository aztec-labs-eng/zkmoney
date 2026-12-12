/**
 * The wire types of the Card System's two HTTP services the wallet calls: the Card API (`packages/card-api`) and the
 * Co-signer (`packages/cosigner`) of the card repo. They follow what those services send and take. Amounts are
 * decimal strings of token base units (18 decimals, 1 US cent = 10^16). Fields are 0x-hex strings. Times are Unix
 * seconds unless a name says milliseconds.
 */

/** A secp256k1 signature in the limbs Noir takes, each a decimal string. */
export interface WireSignature {
  r_hi: string
  r_lo: string
  s_hi: string
  s_lo: string
}

export interface SessionChallenge {
  challenge: string
}

/** The Vault registration that rides on the session request. The Vault Manager checks it against the chain. */
export interface VaultRegistration {
  vaultAddress: string
  /** The account that claimed the Vault. The Vault Manager checks it against the control note's controller. */
  controller: string
  vaultIndex: number
  /** The 128-byte privacy-key blob (nsk, ivsk, ovsk, tsk), RSA-OAEP (SHA-256) encrypted to the Vault Manager, base64. */
  encryptedKeys: string
  /** The Vault's contract instance as JSON text. It holds no secret. */
  instance: string
}

export interface SessionRequest {
  challenge: string
  /** The recovery public key: 65 bytes, uncompressed, hex. */
  publicKey: string
  /** `r || s`, 64 bytes, hex, over `sessionMessage(challenge, vault)`. */
  signature: string
  vault?: VaultRegistration
}

export interface SessionResponse {
  /** The bearer token of the Card API and the Co-signer. */
  session: string
  userId: string
}

/** What the applicant types. The Card API sends these to the provider. */
export interface Applicant {
  firstName: string
  lastName: string
  email: string
  birthDate: string
  country: string
}

export interface ApplicationRequest {
  application: Applicant
  /** `r || s` hex over `applicationMessage(applicationHash(application))`. */
  signature: string
  kycProof: unknown
  acceptedTerms: true
}

export type ApplicationStatus = "pending" | "approved" | "declined"

export interface ApplicationView {
  status: ApplicationStatus
  providerStatus: string | null
  applicationHash: string
  acceptedTermsAt: number
  updatedAt: number
}

export type CardStatus = "active" | "locked" | "frozen" | "cancelled"

export interface CardView {
  cardId: string
  status: CardStatus
  userLocked: boolean
  providerStatus: string | null
  providerLockSynced: boolean
  /** The Field the Vault names the card by, 0x-hex. */
  cardHash: string
  vault: string | null
  replacedBy: string | null
  createdAt: number
}

export interface LockResult {
  cardId: string
  locked: boolean
  /** False while the provider lock still retries. The card declines at once either way. */
  providerSynced: boolean
}

export interface ReplaceResult {
  newCard: CardView
  oldCardId: string
  providerCancelled: boolean
}

export interface CardDetailsKey {
  /** The provider's RSA public key, PEM. */
  publicKey: string
}

export interface CardDetailsRequest {
  /** The AES key, RSA-OAEP (SHA-256) encrypted to the provider key, base64. */
  encryptedSessionKey: string
}

export interface EncryptedValue {
  iv: string
  data: string
}

export interface CardDetailsResponse {
  encryptedPan: EncryptedValue
  encryptedCvc: EncryptedValue
  expiryMonth: string
  expiryYear: string
}

/** The Vault's balances as the Card API reads them. Token base units as decimal strings. */
export interface VaultView {
  vault: string
  /** What a fast withdrawal can take now. */
  available: string
  credit: string
  tokens: string
  /** Backing that open card payments hold. */
  pending: string
  /** Unix milliseconds. */
  syncedAt: number
  /** One code for each reason that holds funds. */
  whyNotWithdrawable: string[]
}

export interface ApprovalRow {
  provider_txn_id: string
  card_id: string
  amount: string
  backing: string
  status: "open" | "settling" | "settled" | "released"
  reason: string
  auth_time: number
  decided_at: number
}

export interface DecisionRow {
  provider_txn_id: string
  card_id: string | null
  approved: boolean
  /** `ok`, or the decline code: `insufficient_funds`, `cap_txn`, `cap_day`, ... */
  reason: string
  system_decline: boolean
  latency_ms: number
  decided_at: number
}

export interface VaultTxRow {
  id: number
  kind: string
  provider_txn_id: string | null
  seq: number | null
  status: string
  tx_hash: string | null
  block: number | null
  started_at: number
}

export interface HistoryResponse {
  approvals: ApprovalRow[]
  decisions: DecisionRow[]
  vaultTxs: VaultTxRow[]
}

export interface WithdrawalRequest {
  vault: string
  amount: string
}

/** The Co-signer's quote. `controller` is the account it signed for: the wallet checks it. */
export interface WithdrawalQuote {
  vault: string
  controller: string
  amount: string
  nonce: string
  expiry: number
  message: string
  signature: WireSignature
  signatureHex: string
}

export interface CardCoSignRequest {
  vault: string
  cardId: string
}

export interface CardCoSignature {
  vault: string
  cardHash: string
  at: string
  expiry: string
  message: string
  signature: WireSignature
  signatureHex: string
}

/** `GET /key` of the Co-signer. */
export interface CosignerKey {
  /** 65 bytes, uncompressed, hex. */
  publicKey: string
  keyHash: string
}
