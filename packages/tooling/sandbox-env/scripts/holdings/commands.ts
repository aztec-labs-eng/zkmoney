import { WalletError } from "@obsidion/core/errors"
import { holdingCatalog, type Holding } from "@obsidion/core/oxide"
import {
  derived,
  heldShares,
  holdingValue,
  isMoveSettled,
  loadRecords,
  selectHoldings,
  selectMoveState,
  TxInFlightError,
  type HoldingLine,
  type MoveDirection,
  type MoveQuote,
  type MoveRecord,
  type WithdrawalRecord,
} from "@obsidion/front-core/headless"
import { nextOperationId } from "@obsidion/sdk"
import type { Address } from "viem"
import type { HoldingsSession } from "./session.js"

export function holdingOf(session: HoldingsSession, id: string): Holding {
  const holding = session.served.holdings.holdings.find((h) => h.id === id)
  if (!holding) throw new WalletError("holding.noRoute", `no holding ${id}`)
  return holding
}

export async function listHoldings(session: HoldingsSession): Promise<HoldingLine[]> {
  const { served, balances, scope } = session
  await balances.ready
  const catalog = holdingCatalog(served.holdings, served.listed)
  return selectHoldings(catalog, served.holdings, balances.view.get(), scope)
}

export interface Balances {
  main: bigint
  holdings: { line: HoldingLine; shares: bigint; value: bigint }[]
}

export async function readBalances(
  session: HoldingsSession,
  holdingId?: string,
): Promise<Balances> {
  const { served, balances, scope } = session
  if (holdingId !== undefined) holdingOf(session, holdingId)
  await session.refreshBalance()
  const lines = (await listHoldings(session)).filter(
    (line) => holdingId === undefined || line.holdingIds.includes(holdingId),
  )
  const read = balances.view.get()
  return {
    main: heldShares(read, scope, served.main.l2Token) ?? 0n,
    holdings: await Promise.all(
      lines.map(async (line) => {
        const shares = heldShares(read, scope, line.l2Token) ?? 0n
        return { line, shares, value: holdingValue(shares, await session.price(line).read()) }
      }),
    ),
  }
}

async function started(
  session: HoldingsSession,
  start: (operationId: string) => Promise<MoveRecord>,
): Promise<MoveRecord> {
  try {
    return await start(nextOperationId("withdraw"))
  } catch (error) {
    if (!(error instanceof TxInFlightError)) throw error
    const burn = (await session.withdrawals.all()).find((w) => w.l2TxHash === error.txHash)
    const move = burn && (await session.moves.get(burn.localId))
    if (!move) throw error
    return move
  }
}

export function startMove(
  session: HoldingsSession,
  direction: MoveDirection,
  holdingId: string,
  amount: bigint,
  quote?: MoveQuote,
): Promise<MoveRecord> {
  const start = direction === "in" ? session.commands.add : session.commands.withdraw
  return started(session, (operationId) => start(holdingId, amount, operationId, quote))
}

export const startVaultSwap = (
  session: HoldingsSession,
  fromId: string,
  intoId: string,
  amount: bigint,
): Promise<MoveRecord> =>
  started(session, (operationId) => session.commands.vaultSwap(fromId, intoId, amount, operationId))

const stateOf = (move: MoveRecord, burns: readonly WithdrawalRecord[], now: number) => {
  const burn = burns.find((b) => b.localId === move.withdrawalLocalId)
  return selectMoveState(move, burn, now)
}

export function moveState(session: HoldingsSession, id: string) {
  const { moves, withdrawals, now } = session
  return derived([moves.view, withdrawals.list], ({ records }, burns) => {
    const move = records.find((m) => m.id === id)
    return move && stateOf(move, burns.records, now()).kind
  })
}

export function settledMove(session: HoldingsSession, id: string): Promise<MoveRecord> {
  const { view } = session.moves
  let off = () => {}
  return new Promise<MoveRecord>((resolve, reject) => {
    const check = () => {
      const { records, failed } = view.get()
      const move = records.find((m) => m.id === id)
      if (failed) reject(new WalletError("unknown", "the moves' read failed"))
      else if (move && isMoveSettled(move)) resolve(move)
    }
    off = view.subscribe(check)
    check()
  }).finally(() => off())
}

export async function listMoves(session: HoldingsSession) {
  await session.settle()
  const [moves, burns] = await Promise.all([
    loadRecords(session.moves.view),
    session.withdrawals.all(),
  ])
  return [...moves]
    .sort((a, b) => b.startTime - a.startTime)
    .map((move) => ({ move, state: stateOf(move, burns, session.now()) }))
}

export const recoverMove = (session: HoldingsSession, id: string, to?: Address) =>
  session.commands.recover(id, to ?? session.ports.account.recoveryAccount)
