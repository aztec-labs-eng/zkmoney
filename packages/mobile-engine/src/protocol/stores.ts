// The Stores the app reads and the actions it calls by name (internal-docs/mobile/README.md, "The bridge").
import type { EngineActivity } from "./activity"
import type { EngineChats, EngineContacts } from "./contacts"
import type { EngineDeposit } from "./deposits"
import type {
  EngineInvest,
  InvestDepositView,
  InvestWithdrawAsk,
  InvestWithdrawFigures,
} from "./invest"
import type { LinkClaim, LinkRequest, LinkSplit } from "./links"
import type { EngineNotifications } from "./notifications"
import type { Payment, PaymentRun, RequestLinkShare, Sent, TagQuery } from "./payments"
import type { EngineKeyAdd } from "./keyAdd"
import type { EngineSavings } from "./savings"
import type { SavingsMove } from "./savingsMove"
import type { EnginePayWays, EngineSplitForm, EngineSplitPage } from "./splits"
import type { WithdrawCoin, WithdrawSpeedOffer, WithdrawTo } from "./withdraw"

/**
 * A user transaction's Operation, as the app reads it: the fields of front-core's `OperationRecord`
 * that the app reads. Background Operations do not cross.
 */
export interface OperationView {
  operationId: string
  flow: string
  state: "local" | "sent" | "settled" | "failed"
  startedAt: number
  txHash?: string
  failure?: { code: string }
  endedAt?: number
}

/** A persistent Store's records, as front-core's `RecordSet`. */
export interface RecordsView<R> {
  readonly records: readonly R[]
  readonly loaded: boolean
  readonly failed: boolean
}

/** Each Store the app can subscribe to, by name, with the value it holds. */
export interface BridgedStores {
  /** The account's Operations, as the web's notifications panel reads them. */
  operations: RecordsView<OperationView>
  /** The payment the page runs, or ran last. Undefined before the first. */
  paymentRun: PaymentRun | undefined
  activity: EngineActivity
  /**
   * The bell's list. The page stamps its entries and records its facts whether or not the app
   * reads it.
   */
  notifications: EngineNotifications
  contacts: EngineContacts
  chats: EngineChats
  /**
   * The request link `createRequestLink` made last, with what its hand-out shares and its code
   * holds. Undefined until the first.
   */
  requestLink: RequestLinkShare | undefined
  /** The account's deposit addresses. While the app subscribes, the page reads L1 every few seconds. */
  deposits: RecordsView<EngineDeposit>
  /** The account's Savings: what its vaults hold and earn, as the web's Savings view reads it. */
  savings: EngineSavings
  /** A later key's add: P4.4's options, P1.7's cost and P1.8's tracker. */
  keyAdd: EngineKeyAdd
  /**
   * The account's Invest: each investing asset's units, worth and price, as the web's Invest page
   * reads it. While the app subscribes, the page reads the prices every minute.
   */
  invest: EngineInvest
  /**
   * The Invest deposit address `investDeposit` handed out last, and what it took in. Undefined until
   * the first. While the app subscribes, the page reads L1 every few seconds.
   */
  investDeposit: InvestDepositView | undefined
  /**
   * The fast exit offer for withdrawals. While the app subscribes, the page polls the prover tip
   * and epoch ETAs every 30 seconds, matching the web wallet's `fasterOffer`.
   */
  fasterOffer: WithdrawSpeedOffer
  /**
   * The paylink the app opened last, until it closes. The page's own Store, which needs no account
   * and outlives a sign-in. Undefined while no paylink is open.
   */
  linkClaim: LinkClaim | undefined
  /**
   * The request link the app opened last, until it closes. The page's own Store, as `linkClaim`.
   * Undefined while no request link is open.
   */
  linkRequest: LinkRequest | undefined
  /**
   * The split link the app opened last, until it closes. The page's own Store, as `linkClaim`.
   * Undefined while no split link is open.
   */
  linkSplit: LinkSplit | undefined
  /** The split form while it shows (`splitFormAction`). Undefined while none is open. */
  splitForm: EngineSplitForm | undefined
  /** The split page the app opened last (`splitPageAction`). Undefined while none is open. */
  splitPage: EngineSplitPage | undefined
  /** The account's other ways to get paid, which a split shows its payers. */
  payWays: EnginePayWays
}

/** The Stores the page holds for itself, which the app reads before any account signs in. */
export type PageStoreName = "linkClaim" | "linkRequest" | "linkSplit"

export type StoreName = keyof BridgedStores

/** A batch of changed values, by the subscription id the app chose. */
export type StoreValues = Record<string, unknown>

export interface StoreRequests {
  /** The page posts the Store's value now, and again after each change. */
  storeSubscribe: { params: { id: string; store: StoreName }; result: null }
  storeUnsubscribe: { params: { id: string }; result: null }
}

/**
 * Each flow the app runs by name, with its params and what it resolves with. A payment resolves
 * once its transaction is in a block, so a screen follows it through `paymentRun` and `operations`.
 */
export interface BridgedActions {
  /**
   * wallet-features' `sendToContact`: sends the amount to the account `tag` names, and adds them to
   * the contact book. It asks the app for one signature. `requestId` names the request it pays, and
   * `requesterPin` the account a request link was made for, which the send refuses to pay should
   * `tag` name another (`contact.requestMismatch`).
   */
  send: {
    params: Payment & TagQuery & { requestId?: string; requesterPin?: string }
    result: Sent
  }
  /**
   * wallet-features' `createSponsoredLink`: puts the amount in a link that whoever holds it can
   * claim. It asks for one signature.
   */
  createPaylink: { params: Payment; result: Sent & { url: string } }
  /**
   * wallet-features' `openClaimFlow` claim: moves the paylink the page holds as `id` to the account,
   * paid by the link's voucher or the account's ClaimFPC rail. It asks for one signature.
   */
  claimPaylink: { params: { id: string }; result: Sent }
  /**
   * wallet-features' `recoverSponsoredLink`: takes back the money in the paylink this account made
   * that the activity lists as `id`, to the balance. Offered while the item is `cancellable`. It
   * asks for one signature.
   */
  cancelPaylink: { params: { id: string }; result: Sent }
  /**
   * wallet-features' `submitSponsoredWithdrawal`: burns the amount on L2 for `address`, which
   * oxide's relayer pays on L1, less its fee. A `coin` other than DAI is swapped on release, at
   * a minimum just under the page's quote when the burn is built. To another chain,
   * `submitBridgeOut` of `coin`, the chain's default when absent, priced again first: one that
   * lands too much less than `lands`, the reviewed quote's, refuses. An optional `proverTip` (DAI
   * base units as decimal text) buys a fast exit on either route. On Ethereum, an optional `gas`
   * (DAI base units as decimal text) burns on top of the amount and lands as ETH, through
   * `submitFreshAddressWithdrawal`. It asks for one signature.
   */
  withdraw: {
    params: Pick<Payment, "amount"> &
      WithdrawTo & { coin?: WithdrawCoin; lands?: string; proverTip?: string; gas?: string }
    result: Sent
  }
  /**
   * front-core's `Moves.add` or `Moves.withdraw`, as the web's move sheet runs them: burns the move
   * on L2 for its route to land in Savings or the wallet, refused before its passkey when its quote
   * would be. It asks for one signature, and resolves once the burn is in a block.
   */
  moveSavings: { params: SavingsMove; result: Sent }
  /**
   * wallet-features' `submitInvestWithdrawal`: burns an investing asset for `address`, whose release
   * unwraps it and pays ETH, at the fees `reviewed` priced. Refused with `move.quoteChanged` before
   * its passkey when the relayer now takes more. It asks for one signature.
   */
  investWithdraw: { params: InvestWithdrawAsk & { reviewed: InvestWithdrawFigures }; result: Sent }
}
