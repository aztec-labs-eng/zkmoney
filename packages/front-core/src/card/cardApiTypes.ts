/** The shapes of the Card System's HTTP API (`impl-notes/api.md` of the Card System). */

/** Amounts: `cents` are USD cents as numbers, `units` are token base units as decimal strings. */
export type AccountKind = "schnorr" | "ecdsa-r1" | "alpha"

export interface BindChallenge {
  serverSalt: string
  saltEpoch: number
  bindMessage: string
  /** Unix ms. */
  expiry: number
}

export interface BindRequest {
  account: string
  cardAuthPub: string
  saltEpoch: number
  expiry: number
  accountKind: AccountKind
  signingPublicKey: string
  signature: string
  /** The account's whole auth witness as hex, which an alpha account needs to rebuild its address. */
  witness?: string
}

export interface PrivacyKeys {
  nhk: string
  ivsk: string
  ovsk: string
}

export interface RegisterVaultRequest {
  address: string
  index: number
  storeKeys: true
  privacyKeys: PrivacyKeys
}

export interface RegisterVaultResponse {
  address: string
  status: "pending" | "registered"
}

/** The reasons funds are held back from the available figure (B-UFR-20). */
export type FundsReason = string

export interface VaultCaps {
  perTxn: number
  perDay: number
  /** A cap change that is not in force yet, and the L2 time it starts. */
  pending?: { perTxn: number; perDay: number; from: number }
}

export interface VaultSummary {
  address: string
  index: number
  funded: boolean
  finalBalanceCents: number
  availableCents: number
  reasons: FundsReason[]
  caps: VaultCaps
  exit?: { payoutAt: number; amountUnits: string }
}

export interface VaultDetail extends VaultSummary {
  pendingDeposits: { cents: number; visibleAt: number }[]
  holds: { txn: string; cents: number }[]
  owedCents: number
  bufferCents: number
}

export interface WithdrawalPermit {
  nonce: string
  /** L2 unix seconds. */
  expiry: number
  units: string
  signature: { r: string; s: string }
}

export interface CardAddPermit {
  cardLo: string
  cardHi: string
  nonce: string
  expiry: number
  signature: { r: string; s: string } | string
}

export type CardStatus = "issuing" | "active" | "locked" | "replaced" | "cancelled" | string

export interface CardSummary {
  id: string
  status: CardStatus
  last4: string
  locked: boolean
  lockReason?: string | null
  vault: string
  issuedAt: number
  replacedAt?: number | null
}

export interface CardTransaction {
  id: string
  status: string
  authTime: number
  cents: number
  capturedCents: number
  creditedCents: number
  merchant: string | null
  mcc: string | null
  localAmount: string | null
  declineReason?: string | null
  paidOnChain: boolean
  shortfallCents: number
}

export interface Decision {
  card: string
  time: number
  cents: number
  approved: boolean
  reason?: string | null
}

export interface Application {
  email: string
  phone: string
  firstName: string
  lastName: string
  birthDate: string
  countryOfResidence: string
}

export type ApplicationStatus = "received" | "pending" | "approved" | "declined" | "refused"

export interface ApplicationResult {
  status: ApplicationStatus
  reason?: string
}

export interface IssuedCard {
  id: string
  status: CardStatus
  last4: string
}
