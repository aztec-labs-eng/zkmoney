import type { Address, Hex } from "viem"

export interface BridgeTx {
  chainId: number
  to: Address
  data: Hex
  value?: bigint
}

export type BridgeInQuoteRequest = {
  originChainId: number
  inputToken: Address
  destinationChainId: number
  outputToken: Address
  outputSymbol: string
  filledAs?: Address
  depositor: Address
  recipient: Address
} & ({ outputAmount: bigint; inputAmount?: never } | { inputAmount: bigint; outputAmount?: never })

export interface BridgeInQuote {
  inputAmount: bigint
  maxInputAmount: bigint
  outputAmount: bigint
  expectedOutputAmount: bigint
  fee: bigint
  feeUsd?: string
  bridged?: {
    symbol: string
    amount: bigint
    decimals: number
  }
  fillSeconds: number
  expiresAt?: number
  txs: BridgeTx[]
}

export type BridgeInStatus =
  | { status: "pending" }
  | { status: "filled"; fillTxHash: Hex }
  | { status: "refunded"; refundTxHash?: Hex }
  | { status: "expired" }
  | { status: "failed" }

export interface BridgeInProvider {
  quote(request: BridgeInQuoteRequest): Promise<BridgeInQuote>
  status(originChainId: number, originTxHash: Hex): Promise<BridgeInStatus | undefined>
}

export interface BridgeInDeposit {
  originTxHash: Hex
  status: BridgeInStatus
}

export interface BridgeInDepositLookup {
  statusById(originChainId: number, depositId: string): Promise<BridgeInDeposit | undefined>
}

export type BridgeInProviderId = "across"

export interface ReceiptLog {
  address: Address
  topics: readonly Hex[]
  data: Hex
  logIndex: number | null
}

export interface BridgeFill {
  provider: BridgeInProviderId
  originChainId: number
  depositId: string
  depositor: Address
  inputToken: Address
  inputAmount: bigint
  deadline?: number
  token: Address
  value: bigint
}

export type BridgeFillDetector = (
  logs: readonly ReceiptLog[],
  recipient: Address,
) => BridgeFill | undefined

export interface BridgeInPays {
  payee: string
  requestId?: string
}

export interface BridgeInRecord {
  id: string
  originTxHash?: Hex
  replacedHashes?: Hex[]
  originChainId: number
  depositor: Address
  recipient: Address
  symbol: string
  inputAmount: string
  outputAmount: string
  fee: string
  feeUsd?: string
  inputDecimals: number
  outputSymbol: string
  outputDecimals: number
  outputToken?: Address
  bridged?: {
    symbol: string
    amount: string
    decimals: number
  }
  status: "signing" | BridgeInStatus["status"]
  fillTxHash?: Hex
  refundTxHash?: Hex
  startTime: number
  endTime?: number
  call?: { to: Address; data: Hex }
  nonce?: number
  nonceHint?: number
  quoteExpiresAt?: number
  replayed?: true
  pays?: BridgeInPays
  sweepFee?: string
}

export const BRIDGE_IN_TERMINAL: readonly BridgeInRecord["status"][] = [
  "filled",
  "refunded",
  "expired",
  "failed",
]
