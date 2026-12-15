/**
 * What the Card API sends and what the wallet keeps of it. Wire amounts are decimal strings. A
 * Vault amount is in token base units (18 decimals). A transaction amount is in cents, as the
 * provider books it.
 */

/** Base units of the card token in one cent: the token has 18 decimals, a cent is 10^-2. */
export const UNITS_PER_CENT = 10n ** 16n

/** Settings the Card API gives the wallet at start (interfaces.md 5, GET /config). */
export interface CardConfig {
  pca: string
  recordRegistry: string
  cosignerRegistry: string
  vaultClassId: string
  /** Base units per UTC day that a Vault can pay out on records. */
  rateCap: bigint
  token: string
  /** What a card can spend in 30 days, in base units. */
  programCeiling: bigint
  defaultCaps: { perTxn: bigint; perDay: bigint }
}

export type ApplicationStatus = "none" | "pending" | "approved" | "declined" | "issued"

export interface CardApplication {
  status: ApplicationStatus
  /** The user may fix the details and send them again. */
  canCorrect: boolean
}

/** What the provider says about the card, with the Card System's own locks. */
export interface CardRow {
  id: string
  last4: string
  /** `issuing` until the provider confirms the card. */
  status: "issuing" | "active" | "cancelled"
  /** The user locked it. */
  userLock: boolean
  /** The provider locked it. `liftable` can be lifted by the provider, `final` cannot. */
  providerLock: "none" | "liftable" | "final"
  /** An exit request locked it. Only Labs support lifts it. */
  systemLock: boolean
  vault: string
  cardHash: bigint
  issuedAt: number
  /** Set once a Vault knows the card and its hold time is over. */
  activeFrom: number | undefined
  /** Set once a replacement retires the card. */
  retiredFrom: number | undefined
  /** The id of the card that replaced this one. */
  replacedBy: string | undefined
}

export interface PendingDeposit {
  amount: bigint
  /** Unix seconds when the deposit counts as available. */
  availableAt: number
}

export interface PendingCaps {
  perTxn: bigint
  perDay: bigint
  /** Unix seconds when they apply. */
  from: number
}

/** Why funds in a Vault are not withdrawable now. */
export type WithdrawBlock =
  | "buffer"
  | "openTransactions"
  | "pendingDeposit"
  | "shortfall"
  | "exitRequested"
  | "withdrawalOpen"
  | "other"

export interface VaultSummary {
  /** Funds that can pay a purchase now. */
  available: bigint
  /** Funds from final blocks. */
  final: bigint
  /** Funds held for open purchases. */
  backing: bigint
  /** Settled purchases that the Vault has not paid yet. */
  owed: bigint
  /** Funds that a fast withdrawal leaves in the Vault. */
  buffer: bigint
  /** What a fast withdrawal can take now. */
  withdrawable: bigint
  pendingDeposits: readonly PendingDeposit[]
  reasons: readonly WithdrawBlock[]
  caps: { perTxn: bigint; perDay: bigint }
  pendingCaps: PendingCaps | undefined
  /** What the Vault owes the program after a debit it could not pay. */
  shortfall: bigint
}

export type TxnStatus = "pending" | "settled" | "declined" | "reversed" | "refunded"

export interface CardTransaction {
  id: string
  cardId: string
  /** Unix seconds of the authorization. */
  at: number
  status: TxnStatus
  /** Cents. A refund is negative. */
  amountCents: bigint
  merchant: string
  category: string
  localAmount: string | undefined
  localCurrency: string | undefined
  fxFeeCents: bigint | undefined
  /** The Card System's reason code, set on a decline. */
  declineReason: string | undefined
  /** The purchase came while the card was locked or after a replacement. */
  duringLock: boolean
}

export interface WithdrawCosign {
  amount: bigint
  nonce: bigint
  expiry: bigint
  sig: Uint8Array
}

export interface AddCardCosign {
  cardHash: bigint
  retire: bigint
  nonce: bigint
  expiry: bigint
  sig: Uint8Array
}

export interface Shortfall {
  txnId: string
  amount: bigint
  record: {
    version: 1
    card: bigint
    txn: bigint
    authTime: bigint
    debited: bigint
    credited: bigint
    issuedAt: bigint
    sig: Uint8Array
    keySlot: number
  }
}

export interface AuthSalt {
  salt: Uint8Array
  epoch: number
}
