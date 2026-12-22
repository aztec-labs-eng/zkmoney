import { AztecAddress } from "@aztec-labs/aztec.js/addresses"
import {
  bestEffort,
  getOxideToken,
  holdingUsd,
  oneKeyBalances,
  readOneKeyBalances,
  requireTupleField,
  type Chain,
  type ChainFacts,
  type ChainReads,
  type TokenAmount,
} from "@obsidion/front-core/headless"
import {
  readSpendShape,
  type ObsidionWallet,
  type OxideTokenContract,
  type SpendShape,
} from "@obsidion/sdk"
import type { Address } from "viem"

export type MoveReads = Pick<ChainFacts, "feeTokenBridgeTuple" | "bridgeOfToken" | "txAmountCap"> &
  Pick<ChainReads, "holdings">

export async function backupMoveTokens(reads: MoveReads): Promise<string[]> {
  const [main, { holdings }] = await Promise.all([
    reads.feeTokenBridgeTuple.read(),
    reads.holdings.read(),
  ])
  const tokens = [requireTupleField(main, "l2Token"), ...holdings.map((h) => h.held.l2Token)]
  return tokens.filter((t, i) => tokens.findIndex((o) => o.toLowerCase() === t.toLowerCase()) === i)
}

export async function sharesUsd(
  reads: Pick<ChainReads, "holdings" | "holdingPrice">,
  token: string,
  shares: bigint,
): Promise<bigint | undefined> {
  const { holdings } = await reads.holdings.read()
  const holding = holdings.find((h) => h.held.l2Token.toLowerCase() === token.toLowerCase())
  return holding && holdingUsd(shares, await reads.holdingPrice(holding).read())
}

export async function moveValue(
  reads: MoveReads & Pick<ChainReads, "holdingPrice">,
  token: string,
  amount: bigint,
): Promise<bigint | undefined> {
  const main = requireTupleField(await reads.feeTokenBridgeTuple.read(), "l2Token")
  if (main.toLowerCase() === token.toLowerCase()) return amount
  return bestEffort("balance.unread", sharesUsd(reads, token, amount))
}

export async function moveCap(reads: MoveReads, token: string): Promise<bigint> {
  const { portal } = await reads.bridgeOfToken(token).read()
  return reads.txAmountCap(portal as Address).read()
}

export interface MoveBalance {
  token: string
  shape: SpendShape
  cap: bigint
}

export const spendShapes =
  (
    wallet: ObsidionWallet,
    owner: AztecAddress,
    tokenOf: (token: string) => Promise<OxideTokenContract>,
    read = readSpendShape,
  ) =>
  (token: string): Promise<SpendShape> =>
    tokenOf(token).then((oxide) => read(wallet, oxide, owner))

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

export async function readOneKeyAccount(
  reads: MoveReads,
  { wallet, contractService }: Chain,
  account: string,
): Promise<TokenAmount[]> {
  return readOneKeyBalances({
    tokens: () => backupMoveTokens(reads),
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
