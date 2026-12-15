// The shapes of the Card System user API (`packages/card-system/src/user_api.ts` of the zkmoney-card repo). Amounts are
// USD cents as decimal strings, unless a field says "base units".

export type ApplicationStatus = "pending" | "approved" | "declined"

export type CardStatus = "issuing" | "active" | "closed"

export type DeclineReason =
  | "insufficient_funds"
  | "cap_per_transaction"
  | "cap_per_day"
  | "program_ceiling"
  | "card_locked"
  | "card_closed"
  | "withdrawal_pending"
  | "shortfall_unpaid"
  | "restricted"
  | "system"

export type HoldReason =
  | "open_purchase"
  | "payment_not_final"
  | "forced_charge_buffer"
  | "exit_pending"

export type TxnStatus = "pending" | "settled" | "declined" | "reversed" | "refunded"

/** `GET /v1/config`: the deployment that every Vault names. It needs no auth. */
export type CardProgramConfig = {
  token: string
  batcher: string
  registry: string
  /** The base URL of the co-signer, which signs fast withdrawals. */
  cosigner: string
  /** The settler account. It tags the Vault's change notes of each settle, so the PXE must know it as a sender. */
  settler?: string
}

/** The card the wallet shows. */
export type CardRecord = {
  cardId: string
  status: CardStatus
  /** The Card System gives no card digits yet, so this is the end of the provider card ID. */
  last4: string
  userLocked: boolean
  providerLocked: boolean
  systemLocked: boolean
  /** The address of the Vault that the card names, once the Card System registered it. */
  vault: string | null
  /** The card is linked to a Vault, and waits for the Vault writer to verify it on L2. */
  vaultPending: boolean
  replacedBy: string | null
}

export type CardApplication = { status: ApplicationStatus }

/** A card row of `GET /v1/overview`. */
export type OverviewCard = {
  provider_card_id: string
  status: CardStatus
  user_locked: boolean
  system_locked: boolean
  provider_locked: boolean
  vault_id: string | number | null
  pending_vault_id: string | number | null
}

/** A card transaction row of `GET /v1/overview`. Amounts are cents, times are Unix seconds. */
export type OverviewTransaction = {
  provider_txn_id: string
  authorized_at: string | number
  merchant: string | null
  mcc: string | null
  approved: string
  margin: string
  released: string
  captured: string
  credited: string
  final: boolean
  status: string
}

export type OverviewDecline = {
  reason: DeclineReason
  amount: string
  decided_at: string | number
  text: string
}

export type OverviewVault = {
  address: string
  verified: boolean
  spendable: string
  withdrawable: string
  depositsPending: string
  cardCredit: string
  pendingPurchases: string
  owed: string
  shortfall: string
  caps: {
    perTxn: string
    perDay: string
    appliesAt: string | number
    oldPerTxn: string
    oldPerDay: string
  }
  /** `amount` is 0 when no independent withdrawal is open. `recordedAt` is L2 seconds. */
  exit: { amount: string; recordedAt: string | number }
}

/** `GET /v1/overview`. */
export type CardOverview = {
  /** `received`, `pending`, `approved` or `declined`; `null` before an application. */
  application: string | null
  cards: OverviewCard[]
  vault: OverviewVault | null
  transactions?: OverviewTransaction[]
  declines?: OverviewDecline[]
}

/** The provider's encrypted card data. The Card System has no route for it yet. */
export type CardSecretsAnswer = {
  encryptedPan: string
  encryptedCvc: string
  iv: string
  expiry: string
}

export type TransactionMerchant = { name: string; category: string; city?: string; country?: string }

/** The answer of `POST /v1/withdrawals/cosign`. `amount` is cents, and `expiry` is L2 seconds. */
export type WithdrawalGrant = {
  vault: string
  to: string
  amount: string
  expiry: string | number
  nonce: string
  signature: string[]
}

/** What the Card System sends for a refused request. */
export class CardApiError extends Error {
  constructor(
    readonly status: number,
    /** The `error` field of the body, such as `unauthorized` or `exceeds_withdrawable`. */
    readonly code: string,
    readonly body: Record<string, unknown>,
  ) {
    super(`Card System answered ${status} ${code}`)
    this.name = "CardApiError"
  }
}

/** A refusal that the wallet makes before it calls the Card System or the chain. */
export class CardClientError extends Error {
  constructor(
    /**
     * `expired`: the co-signed withdrawal grant ran out before the wallet could send it.
     * `unsupported`: the Card System has no route for this action.
     */
    readonly code: "expired" | "unsupported",
    message: string,
  ) {
    super(message)
    this.name = "CardClientError"
  }
}
