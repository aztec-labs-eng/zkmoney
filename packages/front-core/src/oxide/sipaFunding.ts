import { erc20Abi, getAddress, zeroAddress, type Address, type Hash, type PublicClient } from "viem"
import { SIPA_SWAP_MAX_SLIPPAGE_BPS } from "@obsidion/core/constants"
import { NATIVE_ETH as ROUTE_ETH } from "@obsidion/l1-contracts/deposit_tokens.js"
import {
  isNativeEth,
  readSipaFundingStatus,
  type SipaFundingStatus,
  type SipaFundingTransfer,
  type TokenTransfer,
} from "@obsidion/sdk"
import { WalletError } from "../engine/errors"

export interface SipaFundingToken {
  address: Address
  symbol: string
  decimals: number
}

export const NATIVE_ETH: SipaFundingToken = { address: zeroAddress, symbol: "ETH", decimals: 18 }

const ETH_ROUTE_MARKER = getAddress(ROUTE_ETH.toString())

export { isNativeEth }

export const sweepTokenOf = (token: Address): Address =>
  isNativeEth(token) ? ETH_ROUTE_MARKER : token

function heldOf(balances: ReadonlyMap<string, bigint> | undefined, token: Address) {
  const held = balances?.get(token.toLowerCase())
  return held === undefined && isNativeEth(token) ? balances?.get(zeroAddress) : held
}

export interface SipaFunding {
  token: SipaFundingToken
  status: SipaFundingStatus
  sweepableTokens: Address[]
}

const sameToken = (a: SipaFundingToken, b: SipaFundingToken) =>
  a.address.toLowerCase() === b.address.toLowerCase()

export function inRowUnits(amount: bigint, sent: SipaFundingToken, row: SipaFundingToken): bigint {
  const shift = row.decimals - sent.decimals
  return shift >= 0 ? amount * 10n ** BigInt(shift) : amount / 10n ** BigInt(-shift)
}

export function settledBalance(
  row: SipaFundingToken,
  sent: SipaFundingToken,
  amount: bigint,
): bigint {
  if (sameToken(row, sent)) return amount
  return (amount * (10_000n - SIPA_SWAP_MAX_SLIPPAGE_BPS)) / 10_000n
}

export interface SipaFundingRoute {
  token: SipaFundingToken
  settlesIn?: SipaFundingToken
  fee: bigint
  txAmountCap: bigint
}

export async function readSipaTokenFunding(
  publicClient: PublicClient,
  params: {
    sipa: Address
    token: Address
    settlesIn?: Address
    fee: bigint
    txAmountCap: bigint
    balanceScale?: bigint
    balances?: ReadonlyMap<string, bigint>
  },
): Promise<SipaFundingStatus> {
  const { sipa, token, settlesIn, balances } = params
  const status = (balance: bigint | undefined) =>
    readSipaFundingStatus(publicClient as never, {
      sipa: sipa as never,
      token: token as never,
      fee: params.fee,
      txAmountCap: params.txAmountCap,
      balanceScale: params.balanceScale,
      balance,
    })
  if (!settlesIn || !isNativeEth(token) || isNativeEth(settlesIn))
    return status(heldOf(balances, token))
  const [ether, rowToken] = await Promise.all([
    heldOf(balances, token) ?? publicClient.getBalance({ address: sipa }),
    heldOf(balances, settlesIn) ??
      (publicClient.readContract({
        address: settlesIn,
        abi: erc20Abi,
        functionName: "balanceOf",
        args: [sipa],
      }) as Promise<bigint>),
  ])
  return status(ether > 0n ? ether + rowToken : 0n)
}

const comparable = (funding: Pick<SipaFunding, "status"> & { settlesIn: SipaFundingToken }) =>
  funding.status.scaledBalance * 10n ** BigInt(Math.max(36 - funding.settlesIn.decimals, 0))

export async function readSipaFunding(
  publicClient: PublicClient,
  params: {
    sipa: Address
    routes: readonly SipaFundingRoute[]
    accepted?: (rowBalance: bigint, token: SipaFundingToken) => boolean
    decided?: boolean
    balances?: ReadonlyMap<string, bigint>
  },
): Promise<SipaFunding> {
  if (!params.routes.length)
    throw new WalletError("invariant", "A SIPA funding read needs at least one token")
  const decided = params.decided ?? true
  const read = async (route: SipaFundingRoute) => {
    const settlesIn = route.settlesIn ?? route.token
    const shift = settlesIn.decimals - route.token.decimals
    if (shift < 0)
      throw new WalletError(
        "config.invalid",
        `${route.token.symbol} swaps into a token of fewer decimals`,
      )
    const status = await readSipaTokenFunding(publicClient, {
      sipa: params.sipa,
      token: route.token.address,
      settlesIn: decided ? settlesIn.address : undefined,
      fee: route.fee,
      txAmountCap: route.txAmountCap,
      balanceScale: 10n ** BigInt(shift),
      balances: params.balances,
    })
    const refused =
      status.sweepable && params.accepted && !params.accepted(status.scaledBalance, route.token)
    return {
      token: route.token,
      settlesIn,
      status: refused ? { ...status, sweepable: false } : status,
    }
  }
  const reads = await Promise.allSettled(params.routes.map(read))
  const answers = reads.flatMap((r) => (r.status === "fulfilled" ? [r.value] : []))
  const sweepable = decided ? answers.find((answer) => answer.status.sweepable) : undefined
  const failed = reads.find((r) => r.status === "rejected")
  if (!sweepable && failed) throw failed.reason
  const best =
    sweepable ?? answers.reduce((best, next) => (comparable(next) > comparable(best) ? next : best))
  return {
    token: best.token,
    status: best.status,
    sweepableTokens: decided
      ? answers.filter((answer) => answer.status.sweepable).map((answer) => answer.token.address)
      : [],
  }
}

export function readSipaHolding(
  publicClient: PublicClient,
  sipa: Address,
  tokens: readonly [SipaFundingToken, ...SipaFundingToken[]],
): Promise<SipaFunding> {
  return readSipaFunding(publicClient, {
    sipa,
    routes: tokens.map((token) => ({ token, settlesIn: tokens[0], fee: 0n, txAmountCap: 0n })),
    decided: false,
  })
}

export async function readSipaBalance(
  publicClient: PublicClient,
  sipa: Address,
  tokens: readonly [SipaFundingToken, ...SipaFundingToken[]],
): Promise<bigint> {
  return (await readSipaHolding(publicClient, sipa, tokens)).status.scaledBalance
}

export function firstFunding(
  perToken: readonly SipaFundingTransfer[][],
  fundingTokens: readonly SipaFundingToken[],
): { transfer: SipaFundingTransfer; token: SipaFundingToken } | undefined {
  let first: { transfer: SipaFundingTransfer; token: SipaFundingToken } | undefined
  perToken.forEach((transfers, i) => {
    const transfer = transfers[0]
    if (transfer && (!first || transfer.blockNumber < first.transfer.blockNumber))
      first = { transfer, token: fundingTokens[i] }
  })
  return first
}

export interface SweptFunding {
  token: SipaFundingToken
  gross: bigint
}

export function sweptFunding(
  outflows: readonly TokenTransfer[],
  txHash: Hash,
  fundingTokens: readonly SipaFundingToken[],
): SweptFunding | undefined {
  const out = new Map<string, bigint>()
  for (const flow of outflows) {
    if (flow.txHash.toLowerCase() !== txHash.toLowerCase()) continue
    const token = flow.token.toLowerCase()
    out.set(token, (out.get(token) ?? 0n) + flow.value)
  }
  const swept = fundingTokens.filter((t) => out.has(t.address.toLowerCase()))
  const token = swept.length === 1 ? swept[0] : undefined
  return token ? { token, gross: out.get(token.address.toLowerCase())! } : undefined
}
