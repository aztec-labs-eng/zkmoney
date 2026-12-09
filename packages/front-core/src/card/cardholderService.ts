/**
 * The ports of the card flows, in the wallet's own terms. `CardholderService` holds the calls of the
 * cardholder API and of the vault registration of the card service. Its HTTP adapter comes through
 * `@zkmoney-card/wallet`, and maps each refusal of the services to a `card.*` error code. The
 * contract is the cardholder client of the card repo (`packages/cardholder-client/src/client.ts`)
 * and the cardholder API README.
 */
import { WalletError } from "@obsidion/core/errors"

/** A card's status at the provider. A locked card is `active` with `locked`. */
export type CardStatus = "active" | "blocked" | "expired" | "cancelled"

/** A card of the caller: no full card number, no CVV and no PIN. */
export interface Card {
  cardId: string
  last4: string
  status: CardStatus
  /** The cardholder's lock, which blocks new purchases. */
  locked: boolean
}

/** The caller's card application. `none`: the caller never applied, or a send never reached the provider. */
export type CardApplicationStatus = "none" | "pending" | "approved" | "declined"

/** What the wallet sends with an application: the zkPassport proof and the fields the proof lacks. */
export interface CardApplication {
  proof: unknown
  address: {
    /** ISO 3166-1 alpha-2. */
    country: string
    town: string
    formattedAddress: string
    postCode?: string
  }
  email: string
  /** E.164, for example `+5215512345678`. */
  phoneNumber: string
}

export type CardTransactionState = "pending" | "settled" | "declined" | "reversed" | "refunded"

/** One card transaction with merchant data. A field is absent when the provider gives none. */
export interface CardTransactionRow {
  transactionId: string
  state: CardTransactionState
  /** A decimal number of `currency`, for example `12.5`: not cents, as a currency can have 0, 2 or 3 decimals. */
  amount: string
  currency: string
  /** The time of the purchase, ISO 8601. */
  date: string
  merchantName?: string
  /** The statement description, for example `AMZN MKTP MX`, when the provider sends one. */
  description?: string
}

export interface CardTransactionDetails extends CardTransactionRow {
  merchantCategory?: string
  /** How the card was used, for example in person or online. */
  method?: string
  /** The time of the first clearing, ISO 8601. */
  settledAt?: string
  /** Each other merchant field the provider gives, by the provider's name for it. */
  merchant?: Record<string, string>
}

/** One page of card transactions, in the provider's order. */
export interface CardTransactionPage {
  rows: CardTransactionRow[]
  /** The cursor of the next page. Absent: this is the last page. */
  next?: string
}

/**
 * The vault keys sealed to the key store of the card service's Vault Manager, each part base64: the
 * envelope of `sealVaultKeys` of `@zkmoney-card/wallet`. Only the Vault Manager opens it.
 */
export interface SealedVaultKeys {
  kmsKeyId: string
  wrappedDataKey: string
  nonce: string
  ciphertext: string
}

/**
 * The link of a card to its vault. The first registration of a vault carries its keys; a later card
 * of the same vault (a replacement) sends none.
 */
export interface VaultLink {
  /** The vault address. */
  vault: string
  cardId: string
  sealed?: SealedVaultKeys
}

/**
 * The control routes of a card sandbox or of a dev tier's provider simulator (`/sandbox/...`): the
 * Sandbox tools' shortcuts. A simulator asks for HTTP Basic: the person types the credentials, and
 * the port keeps them in memory only.
 */
export interface CardControl {
  /** The routes ask for credentials, and the person has given none yet (or wrong ones). */
  needsCredentials(): boolean
  setCredentials(user: string, password: string): void
  post(path: string, body: object): Promise<Record<string, unknown>>
}

/** The regions of the waitlist form. The waitlist service refuses any other. */
export const WAITLIST_REGIONS = ["EU", "US", "UK", "LATAM", "OTHER"] as const
export type WaitlistRegion = (typeof WAITLIST_REGIONS)[number]

/**
 * The calls of the card flows. Every method needs a caller but `isEligible` and `joinWaitlist`. A
 * refusal throws a `WalletError` with a `card.*` code. A card call of a caller with no approved
 * application throws `card.noCardAccount`.
 */
export interface CardholderService {
  /** True: the program issues cards in `country` (ISO 3166-1 alpha-2). */
  isEligible(country: string): Promise<boolean>
  /** Puts the email on the waitlist of `region`. */
  joinWaitlist(email: string, region: WaitlistRegion): Promise<void>
  /** Sends the caller's application. Its status is then `pending`. */
  apply(application: CardApplication): Promise<void>
  applicationStatus(): Promise<CardApplicationStatus>
  /** Each card of the caller in the order of issue, active and cancelled. */
  listCards(): Promise<Card[]>
  /**
   * The caller's active card. The services issue the first card when they read an approved
   * application, so this reads the application, then the card.
   */
  issueCard(): Promise<Card>
  listTransactions(
    cardId: string,
    page?: { cursor?: string; limit?: number },
  ): Promise<CardTransactionPage>
  /** Undefined: the provider has no such transaction for this card. */
  readTransaction(
    cardId: string,
    transactionId: string,
  ): Promise<CardTransactionDetails | undefined>
  lock(cardId: string): Promise<Card>
  unlock(cardId: string): Promise<Card>
  /** Cancels the active card for good, and gives the new card. */
  replace(cardId: string): Promise<Card>
  /**
   * Links the card to its vault. The services accept it only once the vault holds the card's key
   * on the L2 (`add_card`). A link the services already have changes nothing.
   */
  registerVault(link: VaultLink): Promise<void>
}

/**
 * The zkPassport step of an application. It gives the proof that `apply` sends. The proof stays in
 * memory, and the wallet stores none of it.
 */
export interface CardIdentity {
  proof(signal?: AbortSignal): Promise<unknown>
}

/** A card vault, as its owner reads it. Amounts are base units of the wallet token. */
export type CardVaultState =
  | { set: false }
  | {
      set: true
      /** What the person can withdraw. The card spends it after `cardCredit`. */
      available: bigint
      /** What pending card transactions hold. */
      held: bigint
      /** Refunds to the card. The card spends them first. The person cannot withdraw them. */
      cardCredit: bigint
      /** The withdrawal this device requested. The funds stay in `available` until `withdraw` moves them. */
      withdrawal?: CardVaultWithdrawal
    }

/** A requested withdrawal. The vault moves it only after its delay. */
export interface CardVaultWithdrawal {
  amount: bigint
  /** Milliseconds since the Unix epoch: from then on, `withdraw` with `amount` moves the funds. */
  withdrawableAt: number
}

/**
 * The vault steps of a card, which run in the browser with the person's account. The vault calls
 * fill this port: make the account's vault from its secret, add the card to it, register it
 * through `CardholderService` with its keys sealed to the card service, deposit, read and withdraw.
 */
export interface CardVaults {
  read(cardId: string): Promise<CardVaultState>
  /** Makes the card's vault and registers it with the card service. A second call does nothing. */
  setUp(cardId: string): Promise<void>
  /** Moves `amount` from the primary balance to the card's vault, in one Aztec transaction. */
  deposit(cardId: string, amount: bigint): Promise<void>
  /**
   * Moves `amount` from the card's vault to the primary balance, in two steps. The first call
   * requests the withdrawal: `read` then gives it with its `withdrawableAt`. A call with the same
   * amount after that time moves the funds. Before that time it fails with
   * `card.withdrawalNotReady`. A call with another amount requests that amount instead.
   */
  withdraw(cardId: string, amount: bigint): Promise<void>
}

/**
 * The vault port of a build with no vault calls: each call fails with `card.vaultsUnavailable`, so
 * the screens show why the vault step stops.
 */
export function unavailableCardVaults(): CardVaults {
  const refuse = () => Promise.reject(new WalletError("card.vaultsUnavailable"))
  return { read: refuse, setUp: refuse, deposit: refuse, withdraw: refuse }
}

/** The identity port of a build with no zkPassport step: a proof request fails with `card.identityUnavailable`. */
export function unavailableCardIdentity(): CardIdentity {
  return { proof: () => Promise.reject(new WalletError("card.identityUnavailable")) }
}
