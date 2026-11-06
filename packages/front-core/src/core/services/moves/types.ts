import type { AztecAddress } from "@aztec-labs/aztec.js/addresses"
import type { Fr } from "@aztec-labs/aztec.js/fields"
import type { HoldingKind, MultiStepFeature, OxideBridge } from "@obsidion/core/oxide"
import type {
  BuiltMove,
  findMoveDeposit,
  HoldingAdapters,
  HoldingRoute,
  MoveArgs,
  MoveBurn,
  MoveDeposit,
  MoveQuote,
  SendArgs,
  SendQuote,
  TermsLimits,
} from "@obsidion/sdk"
import type { Address, Hex } from "viem"
import type { MoveDirection, MoveRecord } from "../../../engine/moveTransition"
import type { Loaded } from "../../../engine/recordSource"
import type { ReadonlyStore } from "../../../engine/store"
import type { WithdrawalBurnResult } from "../bridge/runWithdrawalBurn"
import type { WithdrawalRecord } from "../bridge/types"
import type { HoldingSummary, ReadyHolding } from "../holdings/listHoldings"

export interface HoldingBalance {
  featureId: string
  kind: HoldingKind
  /** The held bridge's L1 token: a vault's share, or the spot token itself. */
  token: Address
  /** What `token` is worth in: a vault's asset, or the token itself. */
  asset: Address
  /** `token` held on L2. */
  amount: bigint
  /** What `amount` is worth now, in `asset`. */
  value: bigint
  /** The base's token held on L2. */
  base: bigint
}

export interface QuoteOptions {
  /** `amount` is what the route gets; the quote's `amount` adds the tips, priced at one read. */
  tipsOnTop?: boolean
}

/** The L1 blocks one deposit search covers: one bounded `getLogs` per move per pass. */
export const MOVE_SCAN_SPAN = 100_000n

/** The L1 side of a move: the sdk's route module by default. */
export interface MoveRoutes {
  /** Throws `holding.unsupported` when `adapters` lack the holding's conversion or terms. */
  read(holding: ReadyHolding, adapters: HoldingAdapters): Promise<HoldingRoute>
  quote(
    route: HoldingRoute,
    direction: MoveDirection,
    amount: bigint,
    options?: QuoteOptions,
  ): Promise<MoveQuote>
  build(route: HoldingRoute, args: MoveArgs): BuiltMove
  /** Whether the holding's token is the chain's wrapped native token, which leaves as ETH. */
  wrapsNative(holding: ReadyHolding): Promise<boolean>
  /** The tip, in the holding's token, of `amount` sent as `send` asks, and its swap's floor. */
  quoteSend(
    route: HoldingRoute,
    holding: ReadyHolding,
    send: HoldingSend,
    amount: bigint,
  ): Promise<SendQuote>
  /** The burn that pays `send.recipient` what `quote` priced. */
  buildSend(route: HoldingRoute, send: HoldingSend, quote: SendQuote, args: SendArgs): BuiltMove
  findDeposit(
    route: HoldingRoute,
    args: Parameters<typeof findMoveDeposit>[2],
  ): Promise<MoveDeposit | undefined>
  /** Whether the source portal spent the burn's withdrawal: its release ran the route. */
  released(route: HoldingRoute, direction: MoveDirection, withdrawalId: Hex): Promise<boolean>
  limits(route: HoldingRoute): Promise<TermsLimits>
  /** What `amount` of the held token redeems for now. */
  assetsOf(route: HoldingRoute, amount: bigint): Promise<bigint>
  /** USD per whole asset, 18 decimals: the listed price, the base's on a spot base, else one USD. */
  usdPerAsset(holding: ReadyHolding): Promise<bigint>
  /** The token a move burns. */
  token(address: Address): Promise<{ symbol: string; decimals: number }>
  /** What the route's portal deposit commits to: it opens to `secret` and `recipient`. */
  commitment(secret: Fr, recipient: AztecAddress): Promise<Hex>
  /** The L1 head, where a move's deposit search starts. */
  head(): Promise<bigint>
  /** The first L1 block at or after `timeMs`; the head when L1 has not reached it. */
  blockAt(timeMs: number): Promise<bigint>
}

export interface BurnRequest {
  /** Tags the sdk's progress events, so the submission tracker sees the hash. */
  operationId: string
  source: OxideBridge
  amount: bigint
  /** `in` burns the base's token, `out` the holding's; a send burns `out`. */
  direction: MoveDirection
  /** The holding moved: what a front calls the burn. */
  kind: HoldingKind
  /** The withdrawal `buildMove` built, on the executor `feature` names; a send's pays `payee`. */
  multiStep: { feature: MultiStepFeature; operation: BuiltMove["operation"]; payee?: Address }
}

export interface DepositClaim {
  inboxIndex: bigint
  amount: bigint
  messageKey: Hex
  secret: Fr
}

/** Where a send pays: `recipient` on L1, in the token of the spot holding `as`. */
export interface HoldingSend {
  recipient: Address
  as: ReadyHolding
  /** Unwraps the wrapped native token to ETH. */
  native: boolean
}

/** What a send pays, to whom on L1, and the feature id of the spot holding whose token it gets. */
export interface SendOrder {
  amount: bigint
  recipient: Address
  /** The sent holding's own when absent. */
  as?: string
  native?: boolean
}

/** The account's L2 side, which each front supplies. */
export interface MovesAccount {
  address: AztecAddress
  networkId: string
  /** Signs a move's recovery. */
  recoveryAccount: Address
  /** A move's deposit secret and recovery salt, from the master secret and the move's nonce. */
  salts(nonce: Hex): { recipient: Fr; recovery: Fr }
  /** The account's private balance on `bridge`. */
  balance(bridge: OxideBridge): Promise<bigint>
  /**
   * Signs, proves and sends the burn; resolves on its L2 receipt. Awaits `onTxHash` before the
   * node takes the burn.
   */
  burn(
    burn: BurnRequest,
    onTxHash: (txHash: string) => Promise<void>,
  ): Promise<WithdrawalBurnResult>
  /** Waits for the deposit's L1→L2 message and claims it; resolves too when it was claimed. */
  claim(bridge: OxideBridge, deposit: DepositClaim): Promise<void>
  /** The account's move burns on `bridge`, read back from their recovery events. */
  moveBurns(bridge: OxideBridge): Promise<MoveBurn[]>
}

/** One account's moves between its holdings and their bases, by the profile's feature ids. */
export interface Moves {
  /** The profile's holdings, in its order. */
  list(): HoldingSummary[]
  balance(holding: string): Promise<HoldingBalance>
  quote(
    holding: string,
    direction: MoveDirection,
    amount: bigint,
    options?: QuoteOptions,
  ): Promise<MoveQuote>
  /** Moves `amount` of the base's token into the holding; resolves once the burn is on L2. */
  add(holding: string, amount: bigint): Promise<MoveRecord>
  /** Moves `amount` of the holding's token back to its base; resolves once the burn is on L2. */
  withdraw(holding: string, amount: bigint): Promise<MoveRecord>
  /** What {@link send} tips, in the holding's token, and pays. */
  quoteSend(holding: string, order: SendOrder): Promise<SendQuote>
  /**
   * Pays a spot holding to an L1 address, swapped or unwrapped as `order` asks; resolves once the
   * burn is on L2. Its withdrawal record tracks it.
   */
  send(holding: string, order: SendOrder): Promise<WithdrawalRecord>
  /** The move records, newest first. */
  readonly records: ReadonlyStore<Loaded<MoveRecord>>
  /** The burns' records, which the moves' states read. */
  readonly withdrawals: ReadonlyStore<Loaded<WithdrawalRecord>>
}
