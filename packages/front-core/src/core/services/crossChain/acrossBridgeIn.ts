import {
  decodeAbiParameters,
  decodeFunctionData,
  encodeFunctionData,
  erc20Abi,
  isAddressEqual,
  parseAbi,
  parseAbiParameters,
  size,
  slice,
  zeroAddress,
  type Address,
  type Hex,
} from "viem"
import { diagnosticText, WalletError } from "../../../engine/errors"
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
  maxInputAmount?: string
  expectedOutputAmount: string
  minOutputAmount?: string
  fees: { total: AcrossFee; totalMax?: AcrossFee }
  expectedFillTime: number
  quoteExpiryTimestamp: number
  approvalTxns?: AcrossTx[]
  swapTx: AcrossTx
  steps?: { bridge?: { inputAmount?: string; tokenIn?: { symbol?: string } } }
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
        throw new WalletError("bridge.statusMalformed", "Across reports a fill with no transaction")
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

export interface AcrossContracts {
  origin: ReadonlyMap<number, readonly Address[]>
  bridged: ReadonlyMap<number, ReadonlyMap<string, Address>>
  multicallHandler?: Address
}

export type TokenDecimals = (chainId: number, token: Address) => Promise<number>

const ACROSS_ABI = parseAbi([
  "function deposit(bytes32 depositor, bytes32 recipient, bytes32 inputToken, bytes32 outputToken, uint256 inputAmount, uint256 outputAmount, uint256 destinationChainId, bytes32 exclusiveRelayer, uint32 quoteTimestamp, uint32 fillDeadline, uint32 exclusivityParameter, bytes message)",
  "function depositV3(address depositor, address recipient, address inputToken, address outputToken, uint256 inputAmount, uint256 outputAmount, uint256 destinationChainId, address exclusiveRelayer, uint32 quoteTimestamp, uint32 fillDeadline, uint32 exclusivityParameter, bytes message)",
  "function depositNative(address spokePool, address depositor, bytes32 recipient, address inputToken, uint256 inputAmount, bytes32 outputToken, uint256 outputAmount, uint256 destinationChainId, bytes32 exclusiveRelayer, uint32 quoteTimestamp, uint32 fillDeadline, uint32 exclusivityParameter, bytes message)",
  "struct Fees { uint256 amount; address recipient; }",
  "struct BaseDepositData { address inputToken; bytes32 outputToken; uint256 outputAmount; address depositor; bytes32 recipient; uint256 destinationChainId; bytes32 exclusiveRelayer; uint32 quoteTimestamp; uint32 fillDeadline; uint32 exclusivityParameter; bytes message; }",
  "struct SwapAndDepositData { Fees submissionFees; BaseDepositData depositData; address swapToken; address exchange; uint8 transferType; uint256 swapTokenAmount; uint256 minExpectedInputTokenAmount; bytes routerCalldata; bool enableProportionalAdjustment; address spokePool; uint256 nonce; }",
  "function swapAndBridge(SwapAndDepositData swapAndDepositData)",
])

const INSTRUCTIONS = parseAbiParameters(
  "((address target, bytes callData, uint256 value)[] calls, address fallbackRecipient)",
)
const MESSAGE_ABI = parseAbi([
  "function drainLeftoverTokens(address token, address destination)",
  "function transfer(address to, uint256 amount)",
])

interface AcrossDeposit {
  spokePool: Address
  depositor: Hex
  recipient: Hex
  inputToken?: Hex
  wrapped?: Address
  outputToken: Hex
  amount: bigint
  outputAmount: bigint
  destinationChainId: bigint
  message: Hex
  swap?: { minOut: bigint; bridged: Address; submissionFee: bigint }
}

function refuse(check: string, detail: string, cause?: unknown): never {
  throw new WalletError("bridge.quoteFailed", `Across quote ${detail}`, {
    data: { check },
    ...(cause !== undefined && { cause }),
  })
}

function decoded<T>(check: string, read: () => T): T {
  try {
    return read()
  } catch (e) {
    if (e instanceof WalletError) throw e
    return refuse(check, "sent calldata that does not decode", e)
  }
}

function names(word: Hex, address: Address): boolean {
  if (size(word) === 32 && BigInt(slice(word, 0, 12)) !== 0n) return false
  return isAddressEqual(size(word) === 32 ? slice(word, 12) : word, address)
}

function depositOf(call: AcrossTx): AcrossDeposit {
  const { functionName, args } = decoded("call", () =>
    decodeFunctionData({ abi: ACROSS_ABI, data: call.data }),
  )
  switch (functionName) {
    case "deposit":
    case "depositV3": {
      const [depositor, recipient, inputToken, outputToken, amount, outputAmount, chain] = args
      const message = args[11]
      return {
        spokePool: call.to,
        depositor,
        recipient,
        inputToken,
        outputToken,
        amount,
        outputAmount,
        destinationChainId: chain,
        message,
      }
    }
    case "depositNative": {
      const [spokePool, depositor, recipient, wrapped, amount, outputToken, outputAmount, chain] =
        args
      return {
        spokePool,
        depositor,
        recipient,
        wrapped,
        outputToken,
        amount,
        outputAmount,
        destinationChainId: chain,
        message: args[12],
      }
    }
    case "swapAndBridge": {
      const [swapAndDeposit] = args
      const { submissionFees, depositData, swapToken, swapTokenAmount, spokePool } = swapAndDeposit
      return {
        spokePool,
        depositor: depositData.depositor,
        recipient: depositData.recipient,
        inputToken: swapToken,
        outputToken: depositData.outputToken,
        amount: swapTokenAmount,
        outputAmount: depositData.outputAmount,
        destinationChainId: depositData.destinationChainId,
        message: depositData.message,
        swap: {
          minOut: swapAndDeposit.minExpectedInputTokenAmount,
          bridged: depositData.inputToken,
          submissionFee: submissionFees.amount,
        },
      }
    }
  }
}

function checkDelivery(
  deposit: AcrossDeposit,
  request: BridgeInQuoteRequest,
  handler: Address | undefined,
  landing: bigint,
) {
  const native = isAddressEqual(request.outputToken, zeroAddress)
  const filled = native ? request.filledAs : request.outputToken
  if (!filled || !names(deposit.outputToken, filled)) refuse("outputToken", "lands another token")
  if (deposit.outputAmount < landing) refuse("outputAmount", "lands less than quoted")
  if (native && deposit.message !== "0x") refuse("message", "sends native ether through a contract")
  if (deposit.message === "0x") {
    if (!names(deposit.recipient, request.recipient)) refuse("recipient", "pays someone else")
    return
  }
  if (!handler || !names(deposit.recipient, handler))
    refuse("recipient", "pays an unknown contract")
  checkMessage(deposit.message, request, handler)
}

function checkMessage(message: Hex, request: BridgeInQuoteRequest, handler: Address) {
  const { recipient, outputToken } = request
  const [{ calls, fallbackRecipient }] = decoded("message", () =>
    decodeAbiParameters(INSTRUCTIONS, message),
  )
  if (
    !isAddressEqual(fallbackRecipient, zeroAddress) &&
    !isAddressEqual(fallbackRecipient, recipient)
  )
    refuse("message", "falls back to someone else")
  let drained = false
  for (const { target, callData, value } of calls) {
    if (value !== 0n) refuse("message", "sends value")
    const onHandler = isAddressEqual(target, handler)
    if (!onHandler && !isAddressEqual(target, outputToken)) continue
    const { functionName, args } = decoded("message", () =>
      decodeFunctionData({ abi: MESSAGE_ABI, data: callData }),
    )
    if (onHandler) {
      if (functionName !== "drainLeftoverTokens") refuse("message", "makes another handler call")
      const [token, to] = args
      if (isAddressEqual(token, outputToken)) {
        if (!isAddressEqual(to, recipient)) refuse("message", "drains the landing to someone else")
        drained = true
      }
    } else if (functionName !== "transfer" || !isAddressEqual(args[0], recipient)) {
      refuse("message", "moves the landing to someone else")
    }
  }
  if (!drained) refuse("message", "leaves the landing in the handler")
}

async function checkMinSwapOut(
  swap: NonNullable<AcrossDeposit["swap"]>,
  outputAmount: bigint,
  request: BridgeInQuoteRequest,
  contracts: AcrossContracts,
  decimals: TokenDecimals,
) {
  const listed = contracts.bridged.get(request.originChainId)?.get(request.outputSymbol)
  if (!listed || !isAddressEqual(swap.bridged, listed))
    refuse("bridgedToken", "bridges a token the profile does not list for the landing")
  const [bridged, landed] = await Promise.all([
    decimals(request.originChainId, swap.bridged),
    decimals(request.destinationChainId, request.outputToken),
  ]).catch((e: unknown) => {
    throw new WalletError("bridge.quoteFailed", "Across quote's token decimals did not read", {
      cause: e,
    })
  })
  if (swap.minOut * 10n ** BigInt(landed) < outputAmount * 10n ** BigInt(bridged))
    refuse("minSwapOut", "lets its swap return less than lands")
}

async function checkQuote(
  request: BridgeInQuoteRequest,
  body: AcrossSwapApproval,
  contracts: AcrossContracts,
  landing: bigint,
  decimals: TokenDecimals,
): Promise<AcrossDeposit> {
  const { swapTx } = body
  const listed = contracts.origin.get(request.originChainId) ?? []
  const known = (address: Address) => listed.some((c) => isAddressEqual(c, address))
  const native = isAddressEqual(request.inputToken, zeroAddress)
  const inputAmount = BigInt(body.inputAmount)
  const pull = BigInt(body.maxInputAmount ?? body.inputAmount)

  for (const call of [...(body.approvalTxns ?? []), swapTx])
    if (call.chainId !== request.originChainId) refuse("chain", "calls another chain")
  if (!known(swapTx.to)) refuse("target", "calls an unlisted contract")
  for (const approval of body.approvalTxns ?? []) {
    const { functionName, args } = decoded("approval", () =>
      decodeFunctionData({ abi: erc20Abi, data: approval.data }),
    )
    if (
      functionName !== "approve" ||
      !isAddressEqual(approval.to, request.inputToken) ||
      !isAddressEqual(args[0], swapTx.to) ||
      BigInt(approval.value ?? 0) !== 0n
    )
      refuse("approval", "approves something else")
  }
  if (BigInt(swapTx.value ?? 0) !== (native ? pull : 0n)) refuse("value", "sends the wrong value")

  const deposit = depositOf(swapTx)
  if (!known(deposit.spokePool)) refuse("target", "deposits into an unlisted contract")
  if (deposit.swap && deposit.swap.submissionFee !== 0n) refuse("fee", "charges a submission fee")
  if (!names(deposit.depositor, request.depositor)) refuse("depositor", "refunds someone else")
  if (deposit.destinationChainId !== BigInt(request.destinationChainId))
    refuse("destination", "bridges to another chain")
  if (
    pull < inputAmount ||
    (request.inputAmount !== undefined && inputAmount !== request.inputAmount) ||
    deposit.amount < inputAmount ||
    deposit.amount > pull
  )
    refuse("amount", "deposits an amount it did not quote")
  if (!native && (!deposit.inputToken || !names(deposit.inputToken, request.inputToken)))
    refuse("inputToken", "takes another token")
  checkDelivery(deposit, request, contracts.multicallHandler, landing)
  if (deposit.swap)
    await checkMinSwapOut(deposit.swap, deposit.outputAmount, request, contracts, decimals)
  return deposit
}

async function bridgedOf(
  deposit: AcrossDeposit,
  body: AcrossSwapApproval,
  request: BridgeInQuoteRequest,
  contracts: AcrossContracts,
  decimals: TokenDecimals,
): Promise<BridgeInQuote["bridged"]> {
  const token = deposit.swap?.bridged ?? deposit.wrapped
  if (!token) return undefined
  const listed = contracts.bridged.get(request.originChainId) ?? new Map<string, Address>()
  const symbol =
    [...listed].find(([, address]) => isAddressEqual(address, token))?.[0] ??
    body.steps?.bridge?.tokenIn?.symbol
  if (!symbol) return undefined
  let amount = deposit.amount
  if (deposit.swap) {
    const expected = body.steps?.bridge?.inputAmount ?? ""
    const swapped = /^\d+$/.test(expected) ? BigInt(expected) : 0n
    amount = swapped > deposit.swap.minOut ? swapped : deposit.swap.minOut
  }
  const places = await decimals(request.originChainId, token).catch((e: unknown) => {
    throw new WalletError("bridge.quoteFailed", "Across quote's bridged decimals did not read", {
      cause: e,
    })
  })
  return { symbol, amount, decimals: places }
}

interface AcrossError {
  code?: string
  message?: string
}

export class AcrossBridgeIn implements BridgeInProvider, BridgeInDepositLookup {
  constructor(
    private readonly apiUrl: string,
    private readonly contracts: AcrossContracts,
    private readonly decimals: TokenDecimals,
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
    const body = (await this.get(`/swap/approval?${params}`, "quote").catch((e: unknown) => {
      if (e instanceof WalletError && e.code === "bridge.belowFee") throw e
      throw new WalletError("bridge.quoteFailed", "Across quote failed", { cause: e })
    })) as AcrossSwapApproval
    const outputAmount = BigInt(body.minOutputAmount ?? body.expectedOutputAmount)
    if (exactOutput && outputAmount < request.outputAmount) {
      throw new WalletError(
        "invariant",
        `Across quoted ${outputAmount}, short of the ${request.outputAmount} asked for`,
      )
    }
    const deposit = await checkQuote(request, body, this.contracts, outputAmount, this.decimals)
    const bridged = await bridgedOf(deposit, body, request, this.contracts, this.decimals)
    const pull = BigInt(body.maxInputAmount ?? body.inputAmount)
    const approvals = (body.approvalTxns ?? []).map((approval) => ({
      ...approval,
      data: encodeFunctionData({
        abi: erc20Abi,
        functionName: "approve",
        args: [body.swapTx.to, pull],
      }),
    }))
    const fee = body.fees.totalMax ?? body.fees.total
    const usd = fee.amountUsd
    const feeUsd = usd && Number.isFinite(Number(usd)) ? usd : undefined
    return {
      inputAmount: BigInt(body.inputAmount),
      maxInputAmount: pull,
      outputAmount,
      expectedOutputAmount: BigInt(body.expectedOutputAmount),
      fee: BigInt(fee.amount),
      ...(feeUsd !== undefined && { feeUsd }),
      ...(bridged && { bridged }),
      fillSeconds: body.expectedFillTime,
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
      throw new WalletError(
        "bridge.statusMalformed",
        "Across reports a deposit with no origin transaction",
      )
    return { originTxHash: body.depositTxHash, status: statusOf(body) }
  }

  private async get(path: string, name: string): Promise<unknown> {
    const response = await this.fetchImpl(`${this.apiUrl}${path}`, {
      // eslint-disable-next-line local/timer-in-view -- ZKM-1988
      signal: AbortSignal.timeout(TIMEOUT_MS),
    })
    if (response.status === 404 && name === "deposit status") return undefined
    if (!response.ok) {
      // eslint-disable-next-line local/no-swallow -- ZKM-1988
      const refusal = (await response.json().catch(() => ({}))) as AcrossError
      const status = String(response.status)
      const text = "message" in refusal ? diagnosticText(refusal) : ""
      throw new WalletError(
        refusal.code === "AMOUNT_TOO_LOW" ? "bridge.belowFee" : "unknown",
        `Across ${name} returned ${status}${text ? `: ${text}` : ""}`,
        { data: { status } },
      )
    }
    return response.json()
  }
}
