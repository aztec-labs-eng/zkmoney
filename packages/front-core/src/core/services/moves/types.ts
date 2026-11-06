import type { AztecAddress } from "@aztec-labs/aztec.js/addresses"
import type { Fr } from "@aztec-labs/aztec.js/fields"
import type { HoldingKind, MoveRail, OxideBridge } from "@obsidion/core/oxide"
import type {
  findMoveDeposit,
  HoldingAdapters,
  MoveArgs,
  MoveBurn,
  MoveDeposit,
  MoveQuote,
  MoveStep,
  SendArgs,
  SendQuote,
  TermsLimits,
  WithdrawalOptions,
} from "@obsidion/sdk"
import type { Address, Hash, Hex } from "viem"
import type { MoveDirection, MoveEscrow, MoveRecord } from "../../../engine/moveTransition"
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

/** What every port's route carries: the two bridges a move runs between, on L1. */
export interface MoveRoute {
  deployment: {
    base: { portal: Address; token: Address }
    held: { portal: Address; token: Address; asset: Address }
  }
}

/** A move's burn as a port built it: where it pays and what rides it. */
export interface BuiltMove {
  /** The L1 address the burn pays: the executor's route, or the move's escrow. */
  target: Address
  /** The withdrawal executor the burn pays. */
  executor: Address
  calls: MoveStep[]
  payloadBytes: number
  /** What rides the burn: the route on the executor, or the escrow's run. */
  withdrawal: Pick<WithdrawalOptions, "multiStep" | "escrow">
  /** Set on a `skyEscrow` move. */
  escrow?: MoveEscrow
}

export interface L1Call {
  to: Address
  data: Hex
}

/** `ran`: the route delivered into the destination portal. `recovered`: the funds went back to `to` at `at` (ms). */
export type MoveOutcome =
  | { kind: "ran" }
  | { kind: "recovered"; txHash: Hash; to: Address; at: number }

/** What a move's recovery is signed with. */
export interface RecoveryKeys {
  /** The move's salts, from its nonce. */
  salts: { recipient: Fr; recovery: Fr }
  /** The recovery account. */
  account: Address
  /** The recovery account's signature over `digest`. */
  sign(digest: Hex): Promise<Hex>
}

/**
 * The L1 side of a move, one per rail: the sdk's executor routes, and the Sky escrow's. A port's
 * route type is its own; the engine reads `deployment` of it.
 */
export interface MoveRoutes<R extends MoveRoute = MoveRoute> {
  /** Throws `holding.noRoute` on another rail's holding, `holding.unsupported` on one `adapters` cannot bind. */
  read(holding: ReadyHolding, adapters: HoldingAdapters): Promise<R>
  quote(
    route: R,
    direction: MoveDirection,
    amount: bigint,
    options?: QuoteOptions,
  ): Promise<MoveQuote>
  /** The burn `quote` priced; a port reads its own figures off `quote`. */
  build(route: R, args: MoveArgs, quote: MoveQuote): BuiltMove
  /** Whether the holding's token is the chain's wrapped native token, which leaves as ETH. */
  wrapsNative(holding: ReadyHolding): Promise<boolean>
  /** The tip, in the holding's token, of `amount` sent as `send` asks, and its swap's floor. */
  quoteSend(route: R, holding: ReadyHolding, send: HoldingSend, amount: bigint): Promise<SendQuote>
  /** The burn that pays `send.recipient` what `quote` priced. */
  buildSend(route: R, send: HoldingSend, quote: SendQuote, args: SendArgs): BuiltMove
  findDeposit(
    route: R,
    args: Parameters<typeof findMoveDeposit>[2],
  ): Promise<MoveDeposit | undefined>
  /** Whether the source portal spent the burn's withdrawal: the release paid the target. */
  released(route: R, direction: MoveDirection, withdrawalId: Hex): Promise<boolean>
  /**
   * What became of the released funds, as `range`'s blocks show it: an executor's route runs in
   * its release; an escrow runs when someone runs it, is recovered, or waits. Read from chain
   * events, never from code at an address, which a recovery deploys too. The caller keeps the
   * move's scan cursor, one bounded range per pass.
   */
  outcome(
    route: R,
    move: Pick<MoveRecord, "escrow">,
    range: { from: bigint; to: bigint },
  ): Promise<MoveOutcome | undefined>
  /** Whether `burn` is one of this port's moves of `route`. */
  owns(route: R, burn: MoveBurn): boolean
  /**
   * The call that sends a move's funds back to `to`, signed with `keys`, while the route has not
   * run. Absent on a port whose moves have no recovery.
   */
  recover?(route: R, move: MoveRecord, keys: RecoveryKeys, to: Address): Promise<L1Call>
  limits(route: R): Promise<TermsLimits>
  /** What `amount` of the held token redeems for now. */
  assetsOf(route: R, amount: bigint): Promise<bigint>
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
  /** The L1 address the burn pays. */
  target: Address
  /** What rides the burn, as the port built it. */
  withdrawal: BuiltMove["withdrawal"]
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
  /** Signs a recovery as `recoveryAccount` and sends its call; absent on a front that cannot. */
  recovery?: {
    sign(digest: Hex): Promise<Hex>
    /** Sends the call that pays `to`; resolves to the tx hash once mined, throws on a revert. */
    send(call: L1Call, to: Address): Promise<Hex>
  }
  /** A move's deposit secret and recovery salt, from the master secret and the move's nonce, as its rail derives them. */
  salts(nonce: Hex, rail: MoveRail): { recipient: Fr; recovery: Fr }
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
  /** The account's burns on `bridge` that are `rail`'s moves, read back from their recovery events. */
  moveBurns(bridge: OxideBridge, rail: MoveRail): Promise<MoveBurn[]>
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
  /** Whether this account can take the move's funds back while its route has not run. */
  recoverable(move: Pick<MoveRecord, "rail">): boolean
  /**
   * Sends a move's funds back to `to` on L1, signed by the recovery account; resolves to the L1
   * tx hash once mined. Throws `move.noRecovery` on a rail without one or a move past its release.
   */
  recover(holding: string, id: string, to: Address): Promise<Hex>
  /** The move records, newest first. */
  readonly records: ReadonlyStore<Loaded<MoveRecord>>
  /** The burns' records, which the moves' states read. */
  readonly withdrawals: ReadonlyStore<Loaded<WithdrawalRecord>>
}
