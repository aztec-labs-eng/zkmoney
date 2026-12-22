import { encodeFunctionData, erc20Abi, type Hex } from "viem"
import type {
  BridgeInProvider,
  BridgeInQuote,
  BridgeInQuoteRequest,
  BridgeInStatus,
} from "@obsidion/front-core"

export type FakeFill = (originTxHash: Hex) => Promise<Hex | undefined>

const FAKE_FEE = 10_000n

export class FakeBridgeIn implements BridgeInProvider {
  private readonly fills = new Map<Hex, Hex>()

  constructor(private readonly fill: FakeFill, private readonly now: () => number) {}

  async quote(request: BridgeInQuoteRequest): Promise<BridgeInQuote> {
    const outputAmount = request.outputAmount ?? request.inputAmount - FAKE_FEE
    return {
      inputAmount: outputAmount + FAKE_FEE,
      maxInputAmount: outputAmount + FAKE_FEE,
      outputAmount,
      expectedOutputAmount: outputAmount,
      fee: FAKE_FEE,
      fillSeconds: 5,
      expiresAt: this.now() + 5 * 60_000,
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

const DEMO_FILL = `0x${"d".repeat(64)}` as const
export const DEMO_PENDING_BRIDGE_IN = `0x${"b1".repeat(32)}` as const

export const demoBridgeIn = (now: () => number) =>
  new FakeBridgeIn(async (hash) => (hash === DEMO_PENDING_BRIDGE_IN ? undefined : DEMO_FILL), now)
