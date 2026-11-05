import type { AztecAddress } from "@aztec-labs/aztec.js/addresses"
import type { Fr } from "@aztec-labs/aztec.js/fields"
import type { MultiStepFeature, OxideBridge, PositionConversion } from "@obsidion/core/oxide"
import type {
  BoundConversion,
  SendArgs,
  VaultConversions,
  VaultLimits,
  VaultMove,
  VaultMoveArgs,
  VaultMoveDeposit,
  VaultMoveQuote,
  VaultRouteDeployment,
  findVaultMoveDeposit,
} from "@obsidion/sdk"
import type { Address, Hex } from "viem"
import type { PositionDirection, PositionMoveRecord } from "../../../engine/positionMoveTransition"
import type { Loaded } from "../../../engine/recordSource"
import type { ReadonlyStore } from "../../../engine/store"
import type { WithdrawalBurnResult } from "../bridge/runWithdrawalBurn"
import type { WithdrawalRecord } from "../bridge/types"
import type { VaultPosition } from "./listPositions"

/** What a move costs and returns, priced on L1 before the burn. Base units. */
export type PositionQuote = VaultMoveQuote

/**
 * `ready`: a listed vault whose conversion has an implementation. `noRoute`: a listed position no
 * vault move reaches. `unlisted`, `mismatch`: the profile names a feature the manifest lacks, or
 * disagrees with it.
 */
export type PositionAvailability = "ready" | "noRoute" | "unlisted" | "mismatch"

export interface PositionSummary {
  featureId: string
  /** The profile's name, absent on an entry the manifest lacks. */
  name?: string
  conversion?: PositionConversion
  /** Held but not listed: it takes moves out only. */
  exitOnly?: boolean
  availability: PositionAvailability
  detail?: string
}

export interface PositionBalance {
  featureId: string
  vault: Address
  /** The vault's asset. */
  asset: Address
  /** Shares held on L2. */
  shares: bigint
  /** What `shares` redeem for now, in `asset`. */
  assets: bigint
  /** Main's token held on L2. */
  main: bigint
}

/** A vault move's L1 deployment, with its conversion bound to the executor's adapters. */
export interface VaultRoute {
  deployment: VaultRouteDeployment
  conversion: BoundConversion
}

export interface QuoteOptions {
  /** `amount` is what the route gets; the quote's `amount` adds the tips, priced at one read. */
  tipsOnTop?: boolean
}

/** The L1 side of a vault move: the sdk's vault route module by default. */
export interface VaultRoutes {
  /** Throws `UnsupportedVaultPositionError` when `conversions` lacks the position's. */
  read(position: VaultPosition, conversions: VaultConversions): Promise<VaultRoute>
  quote(
    route: VaultRoute,
    direction: PositionDirection,
    amount: bigint,
    options?: QuoteOptions,
  ): Promise<VaultMoveQuote>
  build(route: VaultRoute, args: VaultMoveArgs): VaultMove
  /** Whether the position's token is the chain's wrapped native token, which leaves as ETH. */
  wrapsNative(position: VaultPosition): Promise<boolean>
  /** The relayer tip, in the position's token, of `amount` paid to `recipient` as ETH. */
  quoteToL1(
    route: VaultRoute,
    position: VaultPosition,
    amount: bigint,
    recipient: Address,
  ): Promise<bigint>
  /** The burn that pays `recipient` the position's token as ETH. */
  buildToL1(
    route: VaultRoute,
    position: VaultPosition,
    recipient: Address,
    args: SendArgs,
  ): VaultMove
  findDeposit(
    route: VaultRoute,
    args: Parameters<typeof findVaultMoveDeposit>[2],
  ): Promise<VaultMoveDeposit | undefined>
  limits(route: VaultRoute): Promise<VaultLimits>
  /** What `shares` redeem for now. */
  assetsOf(route: VaultRoute, shares: bigint): Promise<bigint>
  /** USD per whole asset, 18 decimals: the profile's price source, else one USD. */
  usdPerAsset(position: VaultPosition): Promise<bigint>
  /** The token a move burns. */
  token(address: Address): Promise<{ symbol: string; decimals: number }>
  /** What the route's portal deposit commits to: it opens to `secret` and `recipient`. */
  commitment(secret: Fr, recipient: AztecAddress): Promise<Hex>
  /** The L1 head, where a move's deposit search starts. */
  head(): Promise<bigint>
}

export interface PositionBurn {
  /** Tags the sdk's progress events, so the submission tracker sees the hash. */
  operationId: string
  source: OxideBridge
  amount: bigint
  /** The withdrawal `buildVaultMove` built, on the executor `feature` names. */
  multiStep: { feature: MultiStepFeature; operation: VaultMove["operation"] }
}

export interface PositionDeposit {
  inboxIndex: bigint
  amount: bigint
  messageKey: Hex
  secret: Fr
}

/** The account's L2 side, which each front supplies. */
export interface PositionsAccount {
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
    burn: PositionBurn,
    onTxHash: (txHash: string) => Promise<void>,
  ): Promise<WithdrawalBurnResult>
  /** Waits for the deposit's L1→L2 message and claims it; resolves too when it was claimed. */
  claim(bridge: OxideBridge, deposit: PositionDeposit): Promise<void>
}

/** One account's vault positions, by the profile's feature ids. */
export interface Positions {
  /** The profile's positions, in its order. */
  list(): PositionSummary[]
  balance(featureId: string): Promise<PositionBalance>
  quote(
    featureId: string,
    direction: PositionDirection,
    amount: bigint,
    options?: QuoteOptions,
  ): Promise<PositionQuote>
  /** Moves `assets` of Main's token into the vault; resolves once the burn is on L2. */
  add(featureId: string, assets: bigint): Promise<PositionMoveRecord>
  /** Moves `shares` of the vault back to Main; resolves once the burn is on L2. */
  withdraw(featureId: string, shares: bigint): Promise<PositionMoveRecord>
  recover(featureId: string, id: string, to: Address): Promise<PositionMoveRecord>
  /** The relayer tip of {@link withdrawToL1}, in the position's token. */
  quoteToL1(featureId: string, amount: bigint, recipient: Address): Promise<bigint>
  /**
   * Pays `amount` of a wrapped native token position to `recipient` on L1 as ETH; resolves once
   * the burn is on L2. Its withdrawal record tracks it.
   */
  withdrawToL1(featureId: string, amount: bigint, recipient: Address): Promise<WithdrawalRecord>
  /** Newest first. */
  readonly moves: ReadonlyStore<Loaded<PositionMoveRecord>>
  /** The burns' records, which the moves' states read. */
  readonly withdrawals: ReadonlyStore<Loaded<WithdrawalRecord>>
}
