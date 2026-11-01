import { encodeFunctionData, erc20Abi, type Hex } from "viem"
import type { BridgeInProvider, BridgeInQuote, BridgeInQuoteRequest, BridgeInStatus } from "./types"

/** Pays the bridge-in sent in `originTxHash` on the local L1; `undefined` if it knows no such bridge-in. */
export type FakeFill = (originTxHash: Hex) => Promise<Hex | undefined>

const FAKE_FEE = 10_000n

/** Sandbox and e2e only: the origin call is a plain transfer, and the first status read fills it on L1. */
export class FakeBridgeIn implements BridgeInProvider {
  private readonly fills = new Map<Hex, Hex>()

  constructor(private readonly fill: FakeFill) {}

  async quote(request: BridgeInQuoteRequest): Promise<BridgeInQuote> {
    const outputAmount = request.outputAmount ?? request.inputAmount - FAKE_FEE
    return {
      inputAmount: outputAmount + FAKE_FEE,
      maxInputAmount: outputAmount + FAKE_FEE,
      outputAmount,
      fee: FAKE_FEE,
      fillSeconds: 5,
      expiresAt: Date.now() + 5 * 60_000,
      txs: [
        {
          chainId: request.originChainId,
          to: request.inputToken,
          data: encodeFunctionData({
            abi: erc20Abi,
            functionName: "transfer",
            args: [request.recipient, outputAmount + FAKE_FEE],
          }),
        },
      ],
    }
  }

  async status(_originChainId: number, originTxHash: Hex): Promise<BridgeInStatus | undefined> {
    const fillTxHash = this.fills.get(originTxHash) ?? (await this.fill(originTxHash))
    if (!fillTxHash) return undefined
    this.fills.set(originTxHash, fillTxHash)
    return { status: "filled", fillTxHash }
  }
}
