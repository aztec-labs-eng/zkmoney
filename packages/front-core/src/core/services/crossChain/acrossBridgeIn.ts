import { decodeFunctionData, encodeFunctionData, erc20Abi, type Address, type Hex } from "viem"
import { WalletError } from "../../../engine/errors"
import type {
  BridgeInDeposit,
  BridgeInDepositLookup,
  BridgeInProvider,
  BridgeInQuote,
  BridgeInQuoteRequest,
  BridgeInStatus,
  BridgeTx,
} from "./types"

const TIMEOUT_MS = 10_000

interface AcrossTx {
  chainId: number
  to: Address
  data: Hex
  value?: string
}

interface AcrossFee {
  amount: string
  amountUsd?: string
}

interface AcrossSwapApproval {
  inputAmount: string
  /** What the bridge call may pull, slippage included. */
  maxInputAmount?: string
  expectedOutputAmount: string
  minOutputAmount?: string
  /** In the input token. `total` nets the expected swap impact; `totalMax` matches the min output. */
  fees: { total: AcrossFee; totalMax?: AcrossFee }
  expectedFillTime: number
  quoteExpiryTimestamp: number
  approvalTxns?: AcrossTx[]
  swapTx: AcrossTx
}

interface AcrossToken {
  chainId: number
  address: string
  symbol: string
  decimals: number
}

interface AcrossDepositStatus {
  status: "pending" | "slowFillRequested" | "filled" | "expired" | "refunded"
  depositTxHash?: Hex | null
  fillTx?: Hex | null
  depositRefundTxHash?: Hex | null
}

const tx = ({ chainId, to, data, value }: AcrossTx): BridgeTx => ({
  chainId,
  to,
  data,
  ...(value && value !== "0" ? { value: BigInt(value) } : {}),
})

function statusOf(body: AcrossDepositStatus): BridgeInStatus {
  switch (body.status) {
    case "filled":
      if (!body.fillTx)
        throw new WalletError("invariant", "Across reports a fill with no transaction")
      return { status: "filled", fillTxHash: body.fillTx }
    case "refunded":
      return {
        status: "refunded",
        ...(body.depositRefundTxHash ? { refundTxHash: body.depositRefundTxHash } : {}),
      }
    case "expired":
      return { status: "expired" }
    default:
      return { status: "pending" }
  }
}

/** Across asks for an unlimited allowance; this grants only what the bridge call may pull. */
function exactApproval(approval: AcrossTx, amount: bigint): AcrossTx {
  const { functionName, args } = decodeFunctionData({ abi: erc20Abi, data: approval.data })
  if (functionName !== "approve")
    throw new WalletError("invariant", `Across sent a ${functionName} as an approval`)
  return {
    ...approval,
    data: encodeFunctionData({ abi: erc20Abi, functionName: "approve", args: [args[0], amount] }),
  }
}

/**
 * Across refusing an amount under its fees ("Bridge amount A is too low to cover bridge fees F").
 * Both are in the bridged token's units, so `fee / amount` holds in any unit.
 */
export function acrossBelowFee(e: unknown): { amount: bigint; fee: bigint } | undefined {
  const message = e instanceof Error ? e.message : typeof e === "string" ? e : ""
  const match = /Bridge amount (\d+) is too low to cover bridge fees (\d+)/.exec(message)
  return match ? { amount: BigInt(match[1]!), fee: BigInt(match[2]!) } : undefined
}

/** Across's Swap API. A quote's `outputAmount` is the least the recipient receives. */
export class AcrossBridgeIn implements BridgeInProvider, BridgeInDepositLookup {
  private tokens?: Promise<AcrossToken[]>

  constructor(
    private readonly apiUrl: string,
    private readonly fetchImpl: typeof fetch = (...args) => fetch(...args),
  ) {}

  async quote(request: BridgeInQuoteRequest): Promise<BridgeInQuote> {
    const exactOutput = request.outputAmount !== undefined
    const params = new URLSearchParams({
      tradeType: exactOutput ? "exactOutput" : "exactInput",
      amount: (request.outputAmount ?? request.inputAmount).toString(),
      inputToken: request.inputToken,
      originChainId: String(request.originChainId),
      outputToken: request.outputToken,
      destinationChainId: String(request.destinationChainId),
      depositor: request.depositor,
      recipient: request.recipient,
    })
    const body = (await this.get(`/swap/approval?${params}`, "quote")) as AcrossSwapApproval
    const outputAmount = BigInt(body.minOutputAmount ?? body.expectedOutputAmount)
    if (exactOutput && outputAmount < request.outputAmount) {
      throw new WalletError(
        "invariant",
        `Across quoted ${outputAmount}, short of the ${request.outputAmount} asked for`,
      )
    }
    const pull = BigInt(body.maxInputAmount ?? body.inputAmount)
    const approvals = (body.approvalTxns ?? []).map((approval) => exactApproval(approval, pull))
    const fee = body.fees.totalMax ?? body.fees.total
    const usd = fee.amountUsd
    const feeUsd = usd && Number.isFinite(Number(usd)) ? usd : undefined
    return {
      inputAmount: BigInt(body.inputAmount),
      maxInputAmount: pull,
      outputAmount,
      fee: BigInt(fee.amount),
      ...(feeUsd !== undefined && { feeUsd }),
      fillSeconds: body.expectedFillTime,
      // Some routes come back with 0.
      ...(body.quoteExpiryTimestamp > 0 && { expiresAt: body.quoteExpiryTimestamp * 1000 }),
      txs: [...approvals, body.swapTx].map(tx),
    }
  }

  async status(originChainId: number, originTxHash: Hex): Promise<BridgeInStatus | undefined> {
    const params = new URLSearchParams({
      originChainId: String(originChainId),
      depositTxHash: originTxHash,
    })
    const body = (await this.get(`/deposit/status?${params}`, "deposit status")) as
      | AcrossDepositStatus
      | undefined
    return body && statusOf(body)
  }

  async statusById(originChainId: number, depositId: string): Promise<BridgeInDeposit | undefined> {
    const params = new URLSearchParams({ originChainId: String(originChainId), depositId })
    const body = (await this.get(`/deposit/status?${params}`, "deposit status")) as
      | AcrossDepositStatus
      | undefined
    if (!body) return undefined
    if (!body.depositTxHash)
      throw new WalletError("invariant", "Across reports a deposit with no origin transaction")
    return { originTxHash: body.depositTxHash, status: statusOf(body) }
  }

  async token(
    chainId: number,
    address: Address,
  ): Promise<{ symbol: string; decimals: number } | undefined> {
    this.tokens ??= (this.get("/token-list", "token list") as Promise<AcrossToken[]>).catch(
      (e: unknown) => {
        this.tokens = undefined
        throw e
      },
    )
    const found = (await this.tokens).find(
      (t) => t.chainId === chainId && t.address.toLowerCase() === address.toLowerCase(),
    )
    return found && { symbol: found.symbol, decimals: found.decimals }
  }

  /** `undefined` on 404, which Across answers for a deposit it has not indexed yet. */
  private async get(path: string, name: string): Promise<unknown> {
    const response = await this.fetchImpl(`${this.apiUrl}${path}`, {
      signal: AbortSignal.timeout(TIMEOUT_MS),
    })
    if (response.status === 404 && name === "deposit status") return undefined
    if (!response.ok) {
      const { message } = (await response.json().catch(() => ({}))) as { message?: string }
      const status = String(response.status)
      throw new WalletError(
        "unknown",
        `Across ${name} returned ${status}${message ? `: ${message}` : ""}`,
        { data: { status, message: message ?? "" } },
      )
    }
    return response.json()
  }
}
