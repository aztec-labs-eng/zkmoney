import { bestEffortSync, WalletError } from "@obsidion/core/errors"
import {
  backupAddFees,
  backupLinks,
  FUNDING_STATUS,
  fundingFits,
  getOxideToken,
  l1PublicClient,
  directPayout,
  isMoveSettled,
  isWithdrawalGroupTerminal,
  operationIndex,
  unreadDeposits,
  preauthorizedTransfers,
  withdrawalGroupsOf,
  withOperation,
  WITHDRAWAL_TERMINAL_PHASES,
  type BackupAddQuote,
  type BackupLinkHold,
  type Chain,
  type ExecutorReads,
  type MultiStepExecutorReads,
  type ChunkFit,
  type OperationRecord,
  type PaylinkRecord,
  type RecordSet,
  type MoveRecord,
  type WithdrawalRecord,
  type KeyedSession,
  type Loaded,
  type PageChainConfig,
  type Query,
  type QueryFactory,
  type Session,
  unlockedSessionKeys,
} from "@obsidion/front-core/headless"
import {
  fundingAmount,
  readBridgeDestination,
  RotationRouteNotLiveError,
  type FundingAmount,
  type SpendShape,
} from "@obsidion/sdk"
import { readMoveBalances, spendShapes, type MoveBalance, type MoveReads } from "./backupMoveTokens"

/** What the entry reads off the chain before it can be pressed. */
export interface ChainFacts {
  routeLive: boolean
  balance: bigint
  fundingAmount: bigint
  /** The part of the funding that comes back once the backup is active; none without a route. */
  credited: bigint
  chunk: ChunkFit
  /** Whether one transfer from Main Account funds `amount`, such as the funding with a tip. */
  fits: (amount: bigint) => boolean
  /** A move plan exists over every balance the add moves. */
  plan: boolean
  /** How many sponsored transfers the move takes, at most, Savings' shares included. */
  moves: number
  /** What the add costs, before it starts; none while the route is not live. */
  quote?: BackupAddQuote
}

/** What the entry reads off the chain, before it knows this device's open paylinks. */
export interface ChainReads {
  funding: FundingAmount | undefined
  /** Main Account's, which pays the funding and takes the paylink refunds. */
  shape: SpendShape
  cap: bigint
  /** The other balances the add moves: Savings' shares. */
  others?: readonly Pick<MoveBalance, "shape" | "cap">[]
}

// The deposit set is read by the move itself; here a balance held in deposits makes the plan an
// upper bound.
export function chainFacts(
  input: ChainReads & {
    /** The open paylinks' amounts, which land on Main Account's balance before the move. */
    refunds?: readonly bigint[]
  },
): ChainFacts {
  const { funding, shape, cap, others = [], refunds = [] } = input
  const amount = funding?.amount ?? 0n
  const deposits = unreadDeposits(shape)
  // Counted as signing plans them, over what the funding leaves Main Account with the refunds
  // landed; the labels only tell Main Account from the shares. A throw means no plan over this
  // balance and cap; the entry says so.
  const moves = bestEffortSync<number | undefined>(
    "unknown",
    () =>
      preauthorizedTransfers({
        pay: { token: "main", amount },
        holdings: [
          { token: "main", shape, cap },
          ...others.map((o) => ({ token: "shares", ...o })),
        ],
        refunds: refunds.map((refund) => ({ token: "main", amount: refund })),
      }).length,
    undefined,
  )
  const fit = (at: bigint) => fundingFits(at, cap, shape, deposits)
  return {
    routeLive: funding !== undefined,
    balance: shape.balance,
    fundingAmount: amount,
    credited: funding?.credited ?? 0n,
    chunk: fit(amount),
    fits: (at) => fit(at).kind === "fits",
    plan: moves !== undefined,
    moves: moves ?? 0,
    ...(funding && { quote: backupAddFees(funding) }),
  }
}

/** The session the entry's chain reads run in: its keys, its wallet and the page's L1 and chain. */
type ChainReadsSession = KeyedSession &
  Pick<Session, "wallet" | "contractService"> & {
    page: {
      config: Pick<PageChainConfig, "l1Chain" | "l1RpcUrl">
      chain: MoveReads & ExecutorReads & MultiStepExecutorReads
    }
  }

/** The chain reads, and Main Account's token, which the paylinks the add takes back pay in. */
export async function readChainReads(
  session: ChainReadsSession,
  { wallet, contractService }: Chain,
): Promise<ChainReads & { token: string }> {
  const keys = await unlockedSessionKeys(session, wallet)
  if (!keys) throw new WalletError("account.locked", "wallet locked")
  const { config, chain } = session.page
  const client = l1PublicClient(config)
  const envTuple = await chain.feeTokenBridgeTuple.read()
  const [funding, [main, ...others]] = await Promise.all([
    Promise.all([readBridgeDestination(client, envTuple), directPayout(chain, envTuple)]).then(
      ([tuple, { fee: withdrawalFee }]) =>
        fundingAmount(client, { tuple, withdrawalFee, proverTip: 0n }).catch((err: unknown) => {
          if (err instanceof RotationRouteNotLiveError) return undefined
          throw err
        }),
    ),
    readMoveBalances(
      chain,
      spendShapes(wallet, keys.account.getAddress(), (token) =>
        getOxideToken(wallet, contractService, token),
      ),
    ),
  ])
  return { funding, ...main!, others }
}

/**
 * The entry's chain reads for an account at Main Account's balance, once the wallet and the
 * contract service are built: a deposit that lands changes the spend shape, so a new balance is a
 * new read. Every subscribe reads again, unless a read is already out, which it shares.
 */
export const backupChainReads = (
  query: QueryFactory,
  session: ChainReadsSession,
): Query<[account: string, balance: bigint | undefined], ChainReads & { token: string }> => {
  const needs = { wallet: session.wallet, contractService: session.contractService }
  return query<
    [account: string, balance: bigint | undefined],
    ChainReads & { token: string },
    typeof needs
  >("backupChainReads", {
    needs,
    load: (_account, _balance, _signal, chain) => readChainReads(session, chain),
    stale: 0,
  })
}

/**
 * The open paylinks `account` made that the add takes back among `links`, each funded as its
 * operation says, and what holds the add instead. Undefined until a rescan has rebuilt every link
 * the account made; `unreadable` while the latest pass failed or deferred a link, or a read failed.
 */
export function selectBackupLinks(
  rescanned: boolean | undefined,
  links: RecordSet<PaylinkRecord>,
  ops: RecordSet<OperationRecord>,
  opts: { account?: string; network?: string; token?: string; nowSec: number },
): { open: PaylinkRecord[]; hold?: BackupLinkHold } | "unreadable" | undefined {
  if (rescanned === false || links.failed || ops.failed) return "unreadable"
  const { account, network, token, nowSec } = opts
  if (!rescanned || !links.loaded || !ops.loaded || !account || !token) return undefined
  const index = operationIndex(ops.records)
  const statusOf = (link: PaylinkRecord) => FUNDING_STATUS[withOperation(link, index).funding]
  return backupLinks(links.records, statusOf, { account, network, token, nowSec })
}

/**
 * Whether a withdrawal of this wallet's is still on its way, as Activity lists it. A Savings move's
 * burn is left to `savingsMoving`: Activity never lists it as a withdrawal, so one still in flight
 * after its move settled would block the add with nothing pending there. A legacy group counts as
 * its one row, where a leg sent again replaces its first try.
 */
export function withdrawalInFlight(
  moves: readonly Pick<MoveRecord, "withdrawalLocalId" | "replayedFrom">[],
  burns: readonly WithdrawalRecord[],
): boolean {
  const local = new Set(moves.map((move) => move.withdrawalLocalId))
  const replayed = new Set(moves.flatMap((move) => move.replayedFrom?.toLowerCase() ?? []))
  const single = burns.some(
    (burn) =>
      !burn.groupId &&
      !WITHDRAWAL_TERMINAL_PHASES.has(burn.phase) &&
      !burn.skyMove &&
      !burn.vaultMove &&
      !local.has(burn.localId) &&
      !(burn.l2TxHash && replayed.has(burn.l2TxHash.toLowerCase())),
  )
  return single || withdrawalGroupsOf(burns).some((group) => !isWithdrawalGroupTerminal(group))
}

/** Move burns that funded something and no move carries yet: the replay has not rebuilt them. */
export function unadoptedBurns(
  moves: readonly MoveRecord[],
  burns: readonly WithdrawalRecord[],
): number {
  const local = new Set(moves.map((move) => move.withdrawalLocalId))
  const replayed = new Set(moves.map((move) => move.replayedFrom?.toLowerCase()))
  return burns.filter(
    (burn) =>
      (!!burn.skyMove || !!burn.vaultMove) &&
      burn.phase !== "failed" &&
      !local.has(burn.localId) &&
      !replayed.has(burn.l2TxHash?.toLowerCase()),
  ).length
}

/**
 * Whether a Savings move has yet to land. A settled move never blocks the add: a failed burn funded
 * nothing, and a stranded one can't finish here. A Sky burn the replay has not rebuilt yet counts
 * as moving.
 */
export function savingsMoving(
  moves: readonly MoveRecord[],
  burns: readonly WithdrawalRecord[],
): boolean {
  return moves.some((move) => !isMoveSettled(move)) || unadoptedBurns(moves, burns) > 0
}

/** Where the account's Savings moves stand for a switch to the two-key account. */
export type SavingsState = "unread" | "moving" | "settled"

/**
 * Where the Savings moves stand: `unread` until the replay and the saved moves and withdrawals are
 * read, then `moving` while one has yet to land, else `settled`.
 */
export function savingsState(
  replayed: boolean,
  moves: RecordSet<MoveRecord>,
  burns: Loaded<WithdrawalRecord>,
): SavingsState {
  if (!replayed || !moves.loaded || moves.failed || !burns.hydrated) return "unread"
  return savingsMoving(moves.records, burns.records) ? "moving" : "settled"
}

export type EntryFacts = ChainFacts & {
  savingsMoving: boolean
  withdrawalInFlight: boolean
  /** Open paylinks the add takes back, one sponsored refund each. */
  links: number
  /** An open paylink the add waits on instead of taking it back. */
  linkHold?: BackupLinkHold
  /** Money on an old version still to move, or an upgrade not yet finished here. */
  historicBalance: boolean
  upgradeUnfinished: boolean
}

declare module "@obsidion/front-core/headless" {
  interface SessionParts {
    backupChainReads: ReturnType<typeof backupChainReads>
  }
}
