/**
 * The shapes of the Card System's HTTP API. They follow the services' code (`account_api.ts`,
 * `card_api.ts`) where it differs from `impl-notes/api.md`.
 */

/** Amounts: `cents` are USD cents as numbers, `units` are token base units as decimal strings. */
export type AccountKind = "schnorr" | "ecdsa-r1" | "alpha"

export interface BindChallenge {
  serverSalt: string
  saltEpoch: number
  /** Unix ms. */
  expiry: number
}

/** What the account's signing key proves about itself, as the server's `account_verifier.ts` reads it. */
export interface BindProof {
  accountKind: AccountKind
  /** The signing key as hex of x || y (64 bytes). */
  signingPublicKey: string
  /** Fr hex of the account's salt. */
  salt: string
  /** `PublicKeys.toString()` of the account. */
  publicKeys: string
  /** Fr hex; omitted for zero. An alpha account's is the hash of its passkey set. */
  immutablesHash?: string
  signature: string
  /** Alpha accounts: the passkey set's 8 slots (Fr hex), which hash to `immutablesHash`. */
  passkeySet?: string[]
  /** Alpha accounts: the class ID of the account contract (Fr hex). It fixes the signature scheme. */
  classId?: string
  /** Alpha accounts: the 500 fields of the auth witness, each as 32 bytes big-endian, concatenated, as hex. */
  witness?: string
}

export type BindRequest = {
  account: string
  cardAuthPub: string
  saltEpoch: number
  expiry: number
} & BindProof

export interface PrivacyKeys {
  nhk: string
  ivsk: string
  ovsk: string
  /** Not in api.md: the tagging key, which a PXE needs to register the Vault with its keys. */
  tsk?: string
  /** `Point.toString()` of the master message-signing and fallback public keys. */
  mspk?: string
  fbpk?: string
  /** The Vault's address salt and `PublicKeys.toString()`, which the Card System needs to register its keys. */
  salt?: string
  publicKeys?: string
  /** The Vault's k1 recovery public key, each coordinate as hex (DP-8). */
  recovery?: { x: string; y: string }
}

export interface RegisterVaultRequest {
  address: string
  index: number
  storeKeys: boolean
  privacyKeys: PrivacyKeys
}

export interface RegisterVaultResponse {
  address: string
  status: "pending" | "registered"
}

/**
 * Why funds are held back from the available figure (B-UFR-20): `open_purchases`, `payments_not_final`,
 * `withdrawal_in_progress`, `shortfall`, `late_charge_reserve` and `deposit_not_final`.
 */
export type FundsReason = string

export interface VaultCaps {
  perTxn: number
  perDay: number
  /** A cap change that is not in force yet, and the time it starts. */
  pending?: { perTxn: number; perDay: number; from: number | string }
}

export interface VaultSummary {
  address: string
  index: number
  funded: boolean
  finalBalanceCents: number
  latestBalanceCents?: number
  availableCents: number
  /** What a fast withdrawal can take: available less the late-charge reserve. */
  withdrawableCents?: number
  bufferCents?: number
  owedCents?: number
  heldCents?: number
  shortfallCents?: number
  pendingDeposits?: { cents: number; visibleBy?: string; visibleAt?: number }[]
  holds?: { txn: string; cents: number }[]
  reasons: FundsReason[]
  caps: VaultCaps
  exit?: { payoutAt: number | string; amountUnits: string }
}

export type VaultDetail = VaultSummary

export interface WithdrawalPermit {
  nonce: string
  /** L2 unix seconds. */
  expiry: number
  units: string
  signature: { r: string; s: string }
}

/** The co-signature of a card addition, with the provider card id that the Vault stores. */
export interface CardAddPermit {
  cardId: string
  /** The provider id of the card that this one replaces, if any. */
  replacedCardId?: string | null
  vault: string
  nonce: string
  expiry: number
  signature: { r: string; s: string }
}

export type CardStatus = "issuing" | "active" | "locked" | "replaced" | "cancelled" | string

export interface CardSummary {
  id: string
  status: CardStatus
  last4: string | null
  locked: boolean
  /** `user`, `independent_withdrawal` or `provider_<status>`. */
  lockReason?: string | null
  vault: string | null
  registered?: boolean
  /** The provider's card id, which the Vault stores. */
  providerCardId?: string | null
  issuedAt: number | string | null
  replacedAt?: number | string | null
}

export interface CardTransaction {
  id: string
  status: string
  authTime: number | string
  cents: number
  capturedCents: number
  creditedCents: number
  paidOnChainCents?: number
  returnedCents?: number
  shortfallCents: number
  merchant: string | null
  mcc: string | null
  localAmount: string | null
}

/** One authorization decision. `reason` is a decline code, or `approved`. */
export interface Decision {
  request_id: string
  approved: boolean
  reason: string
  amount: number | string
  decided_at: number | string
  txn: string | null
}

export interface Application {
  email: string
  phone: string
  firstName: string
  lastName: string
  birthDate: string
  countryOfResidence: string
}

export type ApplicationStatus = "issued" | "received" | "pending" | "approved" | "declined" | "refused"

export interface ApplicationResult {
  status: ApplicationStatus
  reason?: string | null
}

export interface IssuedCard {
  id: string
  status: CardStatus
  last4?: string | null
}
