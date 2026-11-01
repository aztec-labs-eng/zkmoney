import { decodeFunctionData, encodeFunctionData, erc20Abi, type Address, type Hex } from "viem"
import type { BridgeInProvider, BridgeInQuote, BridgeInQuoteRequest, BridgeInStatus, BridgeTx } from "./types"

const TIMEOUT_MS = 10_000

interface AcrossTx {
  chainId: number
  to: Address
  data: Hex
  value?: string
}

interface AcrossSwapApproval {
  inputAmount: string
  /** What the bridge call may pull, slippage included. */
  maxInputAmount?: string
  expectedOutputAmount: string
  minOutputAmount?: string
  fees: { total: { amount: string } }
  expectedFillTime: number
  quoteExpiryTimestamp: number
  approvalTxns?: AcrossTx[]
  swapTx: AcrossTx
}

interface AcrossDepositStatus {
  status: "pending" | "slowFillRequested" | "filled" | "expired" | "refunded"
  fillTx?: Hex | null
  depositRefundTxHash?: Hex | null
}

const tx = ({ chainId, to, data, value }: AcrossTx): BridgeTx => ({
  chainId,
  to,
  data,
  ...(value && value !== "0" ? { value: BigInt(value) } : {}),
})

/** Across asks for an unlimited allowance; this grants only what the bridge call may pull. */
function exactApproval(approval: AcrossTx, amount: bigint): AcrossTx {
  const { functionName, args } = decodeFunctionData({ abi: erc20Abi, data: approval.data })
  if (functionName !== "approve") throw new Error(`Across sent a ${functionName} as an approval`)
  return {
    ...approval,
    data: encodeFunctionData({ abi: erc20Abi, functionName: "approve", args: [args[0], amount] }),
  }
}

/** Across's Swap API. A quote's `outputAmount` is the least the recipient receives. */
export class AcrossBridgeIn implements BridgeInProvider {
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
      throw new Error(`Across quoted ${outputAmount}, short of the ${request.outputAmount} asked for`)
    }
    const pull = BigInt(body.maxInputAmount ?? body.inputAmount)
    const approvals = (body.approvalTxns ?? []).map((approval) => exactApproval(approval, pull))
    return {
      inputAmount: BigInt(body.inputAmount),
      maxInputAmount: pull,
      outputAmount,
      fee: BigInt(body.fees.total.amount),
      fillSeconds: body.expectedFillTime,
      // Some routes come back with 0.
      ...(body.quoteExpiryTimestamp > 0 && { expiresAt: body.quoteExpiryTimestamp * 1000 }),
      txs: [...approvals, body.swapTx].map(tx),
    }
  }

  async status(originChainId: number, originTxHash: Hex): Promise<BridgeInStatus | undefined> {
    const params = new URLSearchParams({ originChainId: String(originChainId), depositTxHash: originTxHash })
    const body = (await this.get(`/deposit/status?${params}`, "deposit status")) as AcrossDepositStatus | undefined
    if (!body) return undefined
    switch (body.status) {
      case "filled":
        if (!body.fillTx) throw new Error("Across reports a fill with no transaction")
        return { status: "filled", fillTxHash: body.fillTx }
      case "refunded":
        return { status: "refunded", ...(body.depositRefundTxHash ? { refundTxHash: body.depositRefundTxHash } : {}) }
      case "expired":
        return { status: "expired" }
      default:
        return { status: "pending" }
    }
  }

  /** `undefined` on 404, which Across answers for a deposit it has not indexed yet. */
  private async get(path: string, name: string): Promise<unknown> {
    const response = await this.fetchImpl(`${this.apiUrl}${path}`, { signal: AbortSignal.timeout(TIMEOUT_MS) })
    if (response.status === 404 && name === "deposit status") return undefined
    if (!response.ok) {
      const { message } = (await response.json().catch(() => ({}))) as { message?: string }
      throw new Error(`Across ${name} returned ${response.status}${message ? `: ${message}` : ""}`)
    }
    return response.json()
  }
}
