import { AztecAddress } from "@aztec-labs/aztec.js/addresses"
import {
  bestEffort,
  getOxideToken,
  holdingUsd,
  oneKeyBalances,
  readOneKeyBalances,
  requireTupleField,
  type ChainFacts,
  type ChainReads,
  type Session,
  type TokenAmount,
} from "@obsidion/front-core/headless"
import {
  readSpendShape,
  type ObsidionWallet,
  type OxideTokenContract,
  type SpendShape,
} from "@obsidion/sdk"
import type { Address } from "viem"

/** The page's chain reads a backup add's move takes. */
export type MoveReads = Pick<ChainFacts, "feeTokenBridgeTuple" | "bridgeOfToken" | "txAmountCap"> &
  Pick<ChainReads, "holdings">

/**
 * The tokens a backup add moves to the new account: Main Account's first, then each holding's
 * shares.
 */
export async function backupMoveTokens(reads: MoveReads): Promise<string[]> {
  const [main, { holdings }] = await Promise.all([
    reads.feeTokenBridgeTuple.read(),
    reads.holdings.read(),
  ])
  const tokens = [requireTupleField(main, "l2Token"), ...holdings.map((h) => h.held.l2Token)]
  return tokens.filter((t, i) => tokens.findIndex((o) => o.toLowerCase() === t.toLowerCase()) === i)
}

/**
 * What `shares` of the holding whose share token is `token` redeem for, in dollars; undefined
 * where the deployment has no such holding.
 */
export async function sharesUsd(
  reads: Pick<ChainReads, "holdings" | "holdingPrice">,
  token: string,
  shares: bigint,
): Promise<bigint | undefined> {
  const { holdings } = await reads.holdings.read()
  const holding = holdings.find((h) => h.held.l2Token.toLowerCase() === token.toLowerCase())
  return holding && holdingUsd(shares, await reads.holdingPrice(holding).read())
}

/**
 * A move send of `amount` of `token` in dollars: Main Account's at face value, a holding's shares
 * at the holding's price. Undefined where that price does not read: the send goes out without it.
 */
export async function moveValue(
  reads: MoveReads & Pick<ChainReads, "holdingPrice">,
  token: string,
  amount: bigint,
): Promise<bigint | undefined> {
  const main = requireTupleField(await reads.feeTokenBridgeTuple.read(), "l2Token")
  if (main.toLowerCase() === token.toLowerCase()) return amount
  return bestEffort("balance.unread", sharesUsd(reads, token, amount))
}

/** The most one transfer of `token` moves: its own portal's cap. */
export async function moveCap(reads: MoveReads, token: string): Promise<bigint> {
  const { portal } = await reads.bridgeOfToken(token).read()
  return reads.txAmountCap(portal as Address).read()
}

/** A balance the add moves, and the most one transfer of it moves. */
export interface MoveBalance {
  token: string
  shape: SpendShape
  cap: bigint
}

/**
 * How `owner` holds each token, read off its notes in `wallet` through the contract `tokenOf`
 * gives, by `read`.
 */
export const spendShapes =
  (
    wallet: ObsidionWallet,
    owner: AztecAddress,
    tokenOf: (token: string) => Promise<OxideTokenContract>,
    read = readSpendShape,
  ) =>
  (token: string): Promise<SpendShape> =>
    tokenOf(token).then((oxide) => read(wallet, oxide, owner))

/** Each balance a backup add moves, as `shapeOf` reads it, Main Account's first. */
export async function readMoveBalances(
  reads: MoveReads,
  shapeOf: (token: string) => Promise<SpendShape>,
): Promise<MoveBalance[]> {
  return Promise.all(
    (await backupMoveTokens(reads)).map(async (token) => {
      const [shape, cap] = await Promise.all([shapeOf(token), moveCap(reads, token)])
      return { token, shape, cap }
    }),
  )
}

/** What the one-key balance read takes of its session. */
export interface OneKeyReadParts extends Pick<Session, "wallet" | "contractService"> {
  chain: MoveReads
}

/**
 * The one-key account at `account`'s balance in each token a backup add moves, read off its notes
 * in the session's PXE. A token whose read fails is left out.
 */
export async function readOneKeyAccount(
  own: OneKeyReadParts,
  account: string,
  signal: AbortSignal,
): Promise<TokenAmount[]> {
  const [wallet, contractService] = await Promise.all([
    own.wallet.ready(signal),
    own.contractService.ready(signal),
  ])
  return readOneKeyBalances({
    tokens: () => backupMoveTokens(own.chain),
    shape: spendShapes(wallet, AztecAddress.fromStringUnsafe(account), (token) =>
      getOxideToken(wallet, contractService, token),
    ),
  })
}

declare module "@obsidion/front-core/headless" {
  interface SessionParts {
    oneKeyBalances: ReturnType<typeof oneKeyBalances>
  }
}
