/** The card-api's JSON, as `impl-notes/api.md` §6 lists it. Amounts are strings of token base units. */

export interface KycProof {
  /** The zkPassport proof, or the test verifier's stand-in. It commits to the application hash. */
  proof: string
  /** The proof's scope: `hash(application)` as 0x hex. */
  scope: string
  /** Which verifier made it. */
  verifier: "zkpassport" | "test"
}

export interface AcceptedTerms {
  version: string
  /** When the user accepted, as an ISO time. */
  at: string
}

export interface ApplyRequest {
  kycProof: KycProof
  phone: string
  email: string
  acceptedTerms: AcceptedTerms
}

export type ApplicationStatus = "received" | "pending" | "approved" | "declined" | "finalized"

export interface Application {
  status: ApplicationStatus
  reason?: string
}

export type CardStatus = "issuing" | "active" | "cancelled" | string

export interface CardInfo {
  cardId: string
  status: CardStatus
  locked: boolean
  providerLocked: boolean
  exitLock: boolean
  last4: string
  expiry: string
  cardKey: string
  registered: boolean
}

export interface PendingDeposit {
  amount: string
  /** Unix seconds. */
  availableAt: number
}

/** Why part of the funds cannot be withdrawn now. */
export interface HeldFunds {
  reason: string
  amount: string
}

export interface CapsView {
  perTxn: string
  perDay: string
  pending?: { perTxn: string; perDay: string; appliesAt: number }
}

export interface ExitView {
  amount: string
  /** Unix seconds when `complete_exit` first works. */
  completableAt: number
}

export interface VaultView {
  address: string
  available: string
  credit: string
  finalBalance: string
  pendingDeposits: PendingDeposit[]
  reserved: string
  held: HeldFunds[]
  caps: CapsView
  shortfall: string
  exit?: ExitView
}

export interface HistoryItem {
  txnId: string
  cardId: string
  status: string
  amount: string
  localAmount?: string
  currency?: string
  merchant: string
  mcc: string
  category: string
  authTime: number
  declineReason?: string
}

export interface VaultKeysPayload {
  nhk: string
  ivsk: string
  ovsk: string
  tsk: string
}

export interface RegisterRequest {
  vault: string
  keys: VaultKeysPayload
  /** The serialized contract instance, so the Card System can register it in its PXE. */
  instance: string
  /** Whether the Card System keeps the registration after a restart. */
  keep: boolean
}

export interface CardCosign {
  cardKey: string
  nonce: string
  expiry: number
  /** 64-byte Schnorr signature, hex. */
  sig: string
}

export interface WithdrawCosign {
  amount: string
  nonce: string
  expiry: number
  sig: string
}

export interface RevealedCard {
  pan: string
  expiry: string
  cvv: string
}
