/**
 * What the `holdings` commands do, over a session. Each reads the engine's Selectors and Queries,
 * and a move changes only through the `Moves` service: a view of the wallet could call the same.
 */
import { WalletError } from "@obsidion/core/errors"
import { holdingCatalog, investCatalog, isSpot, type Holding } from "@obsidion/core/oxide"
import {
  derived,
  heldShares,
  isMoveSettled,
  loadRecords,
  selectHoldings,
  selectMoveState,
  TxInFlightError,
  type HoldingLine,
  type HoldingPrice,
  type MoveDirection,
  type MoveQuote,
  type MoveRecord,
  type WithdrawalRecord,
} from "@obsidion/front-core/headless"
import { nextOperationId } from "@obsidion/sdk"
import type { Address } from "viem"
import type { HoldingsSession } from "./session.js"

/** The deployment's holding `id`, listed or not. */
export function holdingOf(session: HoldingsSession, id: string): Holding {
  const holding = session.served.holdings.holdings.find((h) => h.id === id)
  if (!holding) throw new WalletError("holding.noRoute", `no holding ${id}`)
  return holding
}

/** The holdings the account sees, as the wallet lists them: its Savings, then its Invest assets. */
export async function listHoldings(session: HoldingsSession): Promise<HoldingLine[]> {
  const { served, balances, scope } = session
  const { holdings } = served
  await balances.ready
  const read = balances.view.get()
  return [
    ...selectHoldings(holdingCatalog(holdings, served.listed), holdings, read, scope),
    ...selectHoldings(investCatalog(holdings, served.invest), holdings, read, scope, "spot"),
  ]
}

export interface Balances {
  /** Main's balance, in its token's base units. */
  main: bigint
  /** Each line's shares, and its price. */
  holdings: { line: HoldingLine; shares: bigint; price: HoldingPrice }[]
}

/** Main's balance and each holding's, read anew; `holdingId` keeps that holding's line only. */
export async function readBalances(
  session: HoldingsSession,
  holdingId?: string,
): Promise<Balances> {
  const { served, balances, scope } = session
  if (holdingId !== undefined) holdingOf(session, holdingId)
  await session.refreshBalance()
  // An unlisted holding has a line only while the account holds its shares.
  const lines = (await listHoldings(session)).filter(
    (line) => holdingId === undefined || line.holdingIds.includes(holdingId),
  )
  const read = balances.view.get()
  return {
    main: heldShares(read, scope, served.main.l2Token) ?? 0n,
    holdings: await Promise.all(
      lines.map(async (line) => {
        const shares = heldShares(read, scope, line.l2Token) ?? 0n
        return { line, shares, price: await session.price(line).read() }
      }),
    ),
  }
}

/** Refuses a sell of an Invest asset, or a swap into or out of one: the CLI runs neither. */
function refuseSpot(session: HoldingsSession, ...ids: string[]) {
  const spot = ids.find((id) => isSpot(holdingOf(session, id)))
  if (spot !== undefined)
    throw new WalletError("holding.noRoute", `the CLI sells or swaps no Invest asset: ${spot}`)
}

/** `start`'s move, or the one whose burn it found already sent. */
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

/**
 * Starts the move; resolves once its burn is mined, or sent with its hash saved: the session's
 * tasks settle that one too. `quote` refuses it if less would now land.
 */
export async function startMove(
  session: HoldingsSession,
  direction: MoveDirection,
  holdingId: string,
  amount: bigint,
  quote?: MoveQuote,
): Promise<MoveRecord> {
  if (direction === "out") refuseSpot(session, holdingId)
  const start = direction === "in" ? session.commands.add : session.commands.withdraw
  return started(session, (operationId) => start(holdingId, amount, operationId, quote))
}

/** Starts a swap of `amount` of `fromId`'s shares into `intoId`, as `startMove` starts a move. */
export async function startVaultSwap(
  session: HoldingsSession,
  fromId: string,
  intoId: string,
  amount: bigint,
): Promise<MoveRecord> {
  refuseSpot(session, fromId, intoId)
  return started(session, (operationId) =>
    session.commands.vaultSwap(fromId, intoId, amount, operationId),
  )
}

const stateOf = (move: MoveRecord, burns: readonly WithdrawalRecord[], now: number) => {
  const burn = burns.find((b) => b.localId === move.withdrawalLocalId)
  return selectMoveState(move, burn, now)
}

/** Where the move stands, as the wallet's views read it; undefined while no record holds `id`. */
export function moveState(session: HoldingsSession, id: string) {
  const { moves, withdrawals, now } = session
  return derived([moves.view, withdrawals.list], ({ records }, burns) => {
    const move = records.find((m) => m.id === id)
    return move && stateOf(move, burns.records, now()).kind
  })
}

/** The move once the session's tasks settle it; rejects when the moves' read fails. */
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

/** Every saved move, newest first, with where it stands after one settle pass. */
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

/** Sends the move's funds back on L1, to `to` or the account's recovery account. */
export const recoverMove = (session: HoldingsSession, id: string, to?: Address) =>
  session.commands.recover(id, to ?? session.ports.account.recoveryAccount)
