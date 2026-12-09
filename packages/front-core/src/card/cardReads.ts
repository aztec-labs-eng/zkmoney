/** The card flows' remote values, each one Query, over the card ports. */
import type { Query, QueryEntry, QueryFactory } from "../engine/runtime/query"
import type { Service } from "../engine/runtime/service"
import type {
  Card,
  CardApplicationStatus,
  CardControl,
  CardholderService,
  CardIdentity,
  CardTransactionDetails,
  CardTransactionPage,
  CardVaults,
  CardVaultState,
} from "./cardholderService"

/** While a view shows it, the application's status is read again this often: the provider decides it. */
export const CARD_APPLICATION_POLL_MS = 10_000
/**
 * While a view shows them, card transactions, a transaction's details and vault balances are read
 * again this often: a pending transaction settles at the provider.
 */
export const CARD_ACTIVITY_POLL_MS = 15_000
/** The transactions the card view lists: the provider's first page. */
export const CARD_TRANSACTIONS_LIMIT = 50

/** The ports of a Page with the Card section. */
export interface CardPorts {
  cardholder: Service<CardholderService>
  vaults: Service<CardVaults>
  identity: Service<CardIdentity>
  /** The control routes of a card sandbox or a provider simulator, for the Sandbox tools. */
  control?: CardControl
}

export interface CardReads {
  application: QueryEntry<CardApplicationStatus>
  /** Each card of the caller, in the order of issue. */
  cards: QueryEntry<readonly Card[]>
  /** The first page of a card's transactions. */
  transactions: Query<[cardId: string], CardTransactionPage>
  transaction: Query<[cardId: string, transactionId: string], CardTransactionDetails | undefined>
  vault: Query<[cardId: string], CardVaultState>
}

/** The Card section of a Page: its ports and its Queries. */
export type CardPage = CardPorts & CardReads

export function openCard(query: QueryFactory, ports: CardPorts): CardPage {
  const { cardholder, vaults } = ports
  return {
    ...ports,
    application: query<[], CardApplicationStatus>("cardApplication", {
      load: async (signal) => (await cardholder.ready(signal)).applicationStatus(),
      poll: CARD_APPLICATION_POLL_MS,
      // An approved application stays approved.
      final: (status) => status === "approved",
    })(),
    cards: query<[], readonly Card[]>("cards", {
      load: async (signal) => (await cardholder.ready(signal)).listCards(),
      stale: 0,
    })(),
    transactions: query<[string], CardTransactionPage>("cardTransactions", {
      load: async (cardId, signal) =>
        (await cardholder.ready(signal)).listTransactions(cardId, {
          limit: CARD_TRANSACTIONS_LIMIT,
        }),
      poll: CARD_ACTIVITY_POLL_MS,
    }),
    transaction: query<[string, string], CardTransactionDetails | undefined>("cardTransaction", {
      load: async (cardId, transactionId, signal) =>
        (await cardholder.ready(signal)).readTransaction(cardId, transactionId),
      poll: CARD_ACTIVITY_POLL_MS,
    }),
    vault: query<[string], CardVaultState>("cardVault", {
      load: async (cardId, signal) => (await vaults.ready(signal)).read(cardId),
      poll: CARD_ACTIVITY_POLL_MS,
    }),
  }
}
