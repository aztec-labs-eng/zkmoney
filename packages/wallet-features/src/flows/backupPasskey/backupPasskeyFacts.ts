import { bestEffortSync, WalletError } from "@obsidion/core/errors"
import {
  backupAddFees,
  backupLinks,
  FUNDING_STATUS,
  fundingFits,
  getOxideToken,
  l1PublicClient,
  requireTupleField,
  isMoveSettled,
  operationIndex,
  unreadDeposits,
  preauthorizedTransfers,
  withOperation,
  WITHDRAWAL_TERMINAL_PHASES,
  type BackupAddQuote,
  type BackupLinkHold,
  type Chain,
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
import type { Address } from "viem"
import { readMoveBalances, spendShapes, type MoveBalance, type MoveReads } from "./backupMoveTokens"

export interface ChainFacts {
  routeLive: boolean
  balance: bigint
  fundingAmount: bigint
  credited: bigint
  chunk: ChunkFit
  fits: (amount: bigint) => boolean
  plan: boolean
  moves: number
  quote?: BackupAddQuote
}

export interface ChainReads {
  funding: FundingAmount | undefined
  shape: SpendShape
  cap: bigint
  others?: readonly Pick<MoveBalance, "shape" | "cap">[]
}

export function chainFacts(
  input: ChainReads & {
    refunds?: readonly bigint[]
  },
): ChainFacts {
  const { funding, shape, cap, others = [], refunds = [] } = input
  const amount = funding?.amount ?? 0n
  const deposits = unreadDeposits(shape)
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

type ChainReadsSession = KeyedSession &
  Pick<Session, "wallet" | "contractService"> & {
    page: { config: Pick<PageChainConfig, "l1Chain" | "l1RpcUrl">; chain: MoveReads }
  }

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
    readBridgeDestination(client, envTuple).then((tuple) =>
      fundingAmount(client, {
        tuple,
        plainWithdrawalExecutor: requireTupleField(envTuple, "plainWithdrawalExecutor") as Address,
        proverTip: 0n,
      }).catch((err: unknown) => {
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

export const withdrawalInFlight = (records: readonly Pick<WithdrawalRecord, "phase">[]) =>
  records.some((record) => !WITHDRAWAL_TERMINAL_PHASES.has(record.phase))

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

export function savingsMoving(
  moves: readonly MoveRecord[],
  burns: readonly WithdrawalRecord[],
): boolean {
  return moves.some((move) => !isMoveSettled(move)) || unadoptedBurns(moves, burns) > 0
}

export type SavingsState = "unread" | "moving" | "settled"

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
  links: number
  linkHold?: BackupLinkHold
  historicBalance: boolean
  upgradeUnfinished: boolean
}

declare module "@obsidion/front-core/headless" {
  interface SessionParts {
    backupChainReads: ReturnType<typeof backupChainReads>
  }
}
