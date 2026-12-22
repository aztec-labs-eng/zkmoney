import type { AztecAddress } from "@aztec-labs/aztec.js/addresses"
import type { Fr } from "@aztec-labs/aztec.js/fields"
import type { OxideBridge } from "@obsidion/core/oxide"
import type { SwapRecovery, WithdrawalOptions, WithdrawArgs } from "@obsidion/sdk"
import type { Address, Hash, Hex } from "viem"
import type { ReadonlyStore } from "../../../engine/store/store"
import type {
  L1Log,
  MoveDeposit,
  MoveDirection,
  MoveQuote,
  MoveRail,
  MoveRailFields,
  MoveRecord,
} from "../../../engine/moves/moveTransition"

export interface RouteHolding {
  id: string
  rail: MoveRail
  base: OxideBridge
  held: OxideBridge
}

export type RailFields<Rail extends MoveRail> = Extract<MoveRailFields, { rail: Rail }>

export type RailMove<Rail extends MoveRail> = RailFields<Rail> & Omit<MoveRecord, "rail" | "escrow">

export interface MoveRoute {
  base: { portal: Address; token: Address }
  held: { portal: Address; token: Address }
}

export interface MoveArgs {
  direction: MoveDirection
  amount: bigint
  from: AztecAddress
  nonce: Hex
  recipientCommitment: Hex
  recovery: SwapRecovery
}

export type BuiltBurn<Rail extends MoveRail = MoveRail> = RailFields<Rail> & {
  target: Address
  withdrawal: Pick<WithdrawalOptions, "multiStep">
  releaseTip: bigint
}

export interface BlockRange {
  from: bigint
  to: bigint
}

export interface FoundDeposit {
  deposit: MoveDeposit
  txHash: Hash
  blockNumber: bigint
}

export interface ReleasedMove {
  withdrawalId: Hex
  release: L1Log
}

export interface FoundRelease extends L1Log {
  at: number
}

export type MoveOutcome =
  | { kind: "ran"; assets: bigint; deposit: FoundDeposit }
  | { kind: "recovered"; txHash: Hash; to: Address; token: Address; blockNumber: bigint }

export interface L1Call {
  to: Address
  data: Hex
}

export interface RecoveryKeys extends SwapRecovery {
  sign: (digest: Hex) => Promise<Hex>
}

export type MoveBurn<Rail extends MoveRail = MoveRail> = RailFields<Rail> & {
  txHash: string
  timestampMs: number
  withdrawalId: Hex
  amount: bigint
  nonce: Hex
  recipientCommitment: Hex
}

export interface VaultSwapRoutes<H extends RouteHolding, R extends MoveRoute, Q extends MoveQuote> {
  quote: (from: R, to: R, amount: bigint) => Promise<Q>
  build: (from: R, to: R, args: MoveArgs, quote: Q) => BuiltBurn<H["rail"]>
  outcome: (
    from: R,
    to: R,
    move: RailFields<H["rail"]> & Pick<MoveRecord, "recipientCommitment"> & ReleasedMove,
    range: BlockRange,
    signal?: AbortSignal,
  ) => Promise<MoveOutcome | undefined>
  owns: (from: R, to: R, burn: MoveBurn) => burn is MoveBurn<H["rail"]>
}

export interface MoveRoutes<
  H extends RouteHolding = RouteHolding,
  R extends MoveRoute = MoveRoute,
  Q extends MoveQuote = MoveQuote,
> {
  readonly rail: H["rail"]
  read: (holding: H) => Promise<R>
  quote?: (route: R, direction: MoveDirection, amount: bigint) => Promise<Q>
  build?: (route: R, args: MoveArgs, quote: Q) => BuiltBurn<H["rail"]>
  commitment: (secret: Fr, recipient: AztecAddress) => Promise<Hex>
  withdrawalSpent: (route: R, direction: MoveDirection, withdrawalId: Hex) => Promise<boolean>
  release: (
    route: R,
    direction: MoveDirection,
    withdrawalId: Hex,
    range: BlockRange,
  ) => Promise<FoundRelease | undefined>
  outcome: (
    route: R,
    move: RailFields<H["rail"]> &
      Pick<MoveRecord, "direction" | "recipientCommitment"> &
      ReleasedMove,
    range: BlockRange,
    signal?: AbortSignal,
  ) => Promise<MoveOutcome | undefined>
  owns: (route: R, burn: MoveBurn) => burn is MoveBurn<H["rail"]>
  recover?: (
    route: R,
    move: RailMove<H["rail"]>,
    keys: RecoveryKeys,
    to: Address,
    release: (executor: Address, tipRecipient: Address) => Promise<WithdrawArgs>,
  ) => Promise<L1Call>
  run?: (route: R, move: RailMove<H["rail"]>, keys: SwapRecovery) => Promise<L1Call>
  releaseCall?: (
    route: R,
    move: RailMove<H["rail"]>,
    release: (executor: Address, tipRecipient: Address) => Promise<WithdrawArgs>,
    tipRecipient: Address,
  ) => Promise<L1Call>
  vaultSwap?: VaultSwapRoutes<H, R, Q>
  assetsOf: (route: R, amount: bigint) => Promise<bigint>
  token: (address: Address) => Promise<{ symbol: string; decimals: number }>
  head: () => Promise<bigint>
  blockAt: (timeMs: number) => Promise<bigint>
}

export interface BurnRequest
  extends Pick<BuiltBurn, "target" | "withdrawal" | "releaseTip">,
    Pick<MoveRecord, "holdingId" | "intoHoldingId" | "nonce"> {
  direction: MoveDirection
  operationId: string
  withdrawalLocalId: string
  source: OxideBridge
  amount: bigint
}

export interface BurnResult {
  txHash: string
  blockNumber: number
}

export interface DepositClaim extends MoveDeposit {
  secret: Fr
}

export interface MovesAccount<Watch = never> {
  address: AztecAddress
  recoveryAccount: Address
  recovery: {
    sign: (digest: Hex) => Promise<Hex>
    send: (call: L1Call, to: Address, watch?: Watch) => Promise<Hash>
  }
  runRoute: (call: L1Call, target: Address, watch?: Watch) => Promise<Hash>
  sendRelease: (build: (tipRecipient: Address) => Promise<L1Call>, watch?: Watch) => Promise<Hash>
  salts: (nonce: Hex, rail: MoveRail) => { recipient: Fr; recovery: Fr }
  balance: (bridge: OxideBridge) => Promise<bigint>
  burn: (request: BurnRequest, signal?: AbortSignal) => Promise<BurnResult>
  messageReady: (messageKey: Hex) => Promise<boolean>
  claim: (bridge: OxideBridge, deposit: DepositClaim, signal?: AbortSignal) => Promise<void>
  moveBurns: (
    bridge: OxideBridge,
    rail: MoveRail,
  ) => Promise<{ burns: MoveBurn[]; unread: boolean }>
  releaseArgs: (
    burn: { txHash: string; source: OxideBridge; executor: Address },
    tipRecipient: Address,
  ) => Promise<WithdrawArgs>
}

export interface RailPorts<
  H extends RouteHolding = RouteHolding,
  R extends MoveRoute = MoveRoute,
  Q extends MoveQuote = MoveQuote,
> {
  routes: MoveRoutes<H, R, Q>
  holdings: readonly H[]
  listed: ReadonlySet<string>
}

export type StartingRoutes<
  H extends RouteHolding = RouteHolding,
  R extends MoveRoute = MoveRoute,
  Q extends MoveQuote = MoveQuote,
> = MoveRoutes<H, R, Q> & Required<Pick<MoveRoutes<H, R, Q>, "quote" | "build">>

export type StartingRail<
  H extends RouteHolding = RouteHolding,
  R extends MoveRoute = MoveRoute,
  Q extends MoveQuote = MoveQuote,
> = Omit<RailPorts<H, R, Q>, "routes"> & { routes: StartingRoutes<H, R, Q> }

export function startingRail<H extends RouteHolding, R extends MoveRoute, Q extends MoveQuote>(
  rail: RailPorts<H, R, Q>,
): StartingRail<H, R, Q> | undefined {
  const { quote, build } = rail.routes
  return quote && build ? { ...rail, routes: { ...rail.routes, quote, build } } : undefined
}

export type BoundRail = <T>(
  use: <H extends RouteHolding, R extends MoveRoute, Q extends MoveQuote>(
    rail: RailPorts<H, R, Q>,
  ) => T,
) => T

export function bindRail<H extends RouteHolding, R extends MoveRoute, Q extends MoveQuote>(
  rail: RailPorts<H, R, Q>,
): BoundRail {
  return (use) => use(rail)
}

export interface MovePorts<Watch = never> {
  rails: ReadonlyStore<readonly BoundRail[]>
  account: MovesAccount<Watch>
}
