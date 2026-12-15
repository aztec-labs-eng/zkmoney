// The shapes of the Card System HTTP API (impl-notes/api.md of the zkmoney-card repo). Amounts are USD cents as
// decimal strings, unless a field says "base units".

export type ApplicationStatus = "pending" | "approved" | "declined"

export type CardStatus = "issuing" | "active" | "closed"

export type DeclineReason =
  | "insufficient_funds"
  | "cap_per_tx"
  | "cap_per_day"
  | "program_ceiling"
  | "card_locked"
  | "card_closed"
  | "exit_pending"
  | "shortfall_unpaid"
  | "restricted"
  | "system"

export type HoldReason =
  | "open_purchase"
  | "payment_not_final"
  | "forced_charge_buffer"
  | "exit_pending"

export type TxnStatus = "pending" | "settled" | "declined" | "reversed" | "refunded"

/** `GET /v1/config` of the Ledger API: the program constants. It needs no auth. */
export type CardProgramConfig = {
  chainId: string | number
  rollupVersion: string | number
  token: string
  registry: string
  batcher: string
  /** The account that makes the Vault notes of settlements and credits. */
  settlerAccount: string
  vaultParams: {
    rateCap: string
    maxTransfer: string
    exitDelay: string
    requestWindow: string
  }
  /** Seconds. A caps change applies after this delay. */
  userChangeDelay: string | number
  provider: string
}

export type ApplicationRequest = {
  kycProof: string
  phone: string
  email: string
  country: string
  disclosuresAcceptedAt: string
}

export type ApplicationAnswer = { status: ApplicationStatus; applicationId: string }

export type CardRecord = {
  cardId: string
  status: CardStatus
  last4: string
  userLocked: boolean
  providerLocked: boolean
  systemLocked: boolean
  vault: string | null
  replacedBy: string | null
}

export type CardSecretsAnswer = {
  encryptedPan: string
  encryptedCvc: string
  iv: string
  expiry: string
}

export type VaultRegistration = {
  vault: string
  /** The Vault constructor arguments, as JSON: each field a decimal or 0x string. */
  params: Record<string, string>
  salt: string
  /** The Vault public keys. The Settler implementation reads them from here. */
  publicKeys: string
  privacyKeys: {
    /** The Settler implementation reads the `master*` names, and `api.md` has the short names. Both are sent. */
    masterNullifierHidingSecretKey: string
    masterIncomingViewingSecretKey: string
    masterOutgoingViewingSecretKey: string
    masterTaggingSecretKey: string
    masterMessageSigningPublicKey: string
    masterFallbackPublicKey: string
    nhk: string
    ivsk: string
    ovsk: string
    tsk: string
    msgPk: string
    fbPk: string
  }
  cardId: string
  cardSalt: string
}

export type CapsWire = { perTx: string; perDay: string }

export type LedgerSummary = {
  balance: string
  credit: string
  reserved: string
  owed: string
  withdrawPending: string
  shortfall: string
  spendable: string
  withdrawable: string
  pendingDeposits: { amount: string; availableAt: string | number }[]
  holds: { reason: HoldReason; amount: string }[]
  caps: CapsWire & { pending?: CapsWire & { appliesAt: string | number } }
  exit?: { amount: string; payoutAt: string | number }
}

export type CardTransaction = {
  txnId: string
  cardId: string
  status: TxnStatus
  amount: string
  localAmount?: string
  localCurrency?: string
  fxFee?: string
  merchant: { name: string; category: string; city?: string; country?: string }
  authorizedAt: string | number
  declineReason?: DeclineReason
}

export type WithdrawalGrant = {
  amountBaseUnits: string
  to: string
  nonce: string
  expiry: string | number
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
    /** `expired`: the co-signed withdrawal grant ran out before the wallet could send it. */
    readonly code: "expired",
    message: string,
  ) {
    super(message)
    this.name = "CardClientError"
  }
}
