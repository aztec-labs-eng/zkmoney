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
  toFunctionSelector,
  zeroAddress,
  type Address,
  type Hex,
} from "viem"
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

/** The Across contracts a quote's calls may name, from the trusted profile. */
export interface AcrossContracts {
  /**
   * Per origin chain: the SpokePool and the periphery. A chain with none quotes nothing. Exchanges
   * are not listed: in `swapAndBridge` the periphery hands the swap amount to its own SwapProxy,
   * which alone calls the exchange, and the deposit's parties come from `depositData`. So an
   * exchange never holds the approval and cannot redirect funds; `checkSwapOut` bounds its loss.
   */
  origin: ReadonlyMap<number, readonly Address[]>
  /** The L1 MulticallHandler a route that swaps on arrival pays. Without it no such route quotes. */
  multicallHandler?: Address
}

/** The SpokePool's deposits and the periphery's native deposit and origin swap. */
const ACROSS_ABI = parseAbi([
  "function deposit(bytes32 depositor, bytes32 recipient, bytes32 inputToken, bytes32 outputToken, uint256 inputAmount, uint256 outputAmount, uint256 destinationChainId, bytes32 exclusiveRelayer, uint32 quoteTimestamp, uint32 fillDeadline, uint32 exclusivityParameter, bytes message)",
  "function depositV3(address depositor, address recipient, address inputToken, address outputToken, uint256 inputAmount, uint256 outputAmount, uint256 destinationChainId, address exclusiveRelayer, uint32 quoteTimestamp, uint32 fillDeadline, uint32 exclusivityParameter, bytes message)",
  "function depositNative(address spokePool, address depositor, bytes32 recipient, address inputToken, uint256 inputAmount, bytes32 outputToken, uint256 outputAmount, uint256 destinationChainId, bytes32 exclusiveRelayer, uint32 quoteTimestamp, uint32 fillDeadline, uint32 exclusivityParameter, bytes message)",
  "struct Fees { uint256 amount; address recipient; }",
  "struct BaseDepositData { address inputToken; bytes32 outputToken; uint256 outputAmount; address depositor; bytes32 recipient; uint256 destinationChainId; bytes32 exclusiveRelayer; uint32 quoteTimestamp; uint32 fillDeadline; uint32 exclusivityParameter; bytes message; }",
  "struct SwapAndDepositData { Fees submissionFees; BaseDepositData depositData; address swapToken; address exchange; uint8 transferType; uint256 swapTokenAmount; uint256 minExpectedInputTokenAmount; bytes routerCalldata; bool enableProportionalAdjustment; address spokePool; uint256 nonce; }",
  "function swapAndBridge(SwapAndDepositData swapAndDepositData)",
])

/** The MulticallHandler's message: the calls it makes with what the fill pays it. */
const INSTRUCTIONS = parseAbiParameters(
  "((address target, bytes callData, uint256 value)[] calls, address fallbackRecipient)",
)
const DRAIN = toFunctionSelector("drainLeftoverTokens(address,address)")
const TRANSFER = toFunctionSelector("transfer(address,uint256)")

/** A bridge call read as the deposit it makes; `swap` is set for an origin swap. */
interface AcrossDeposit {
  spokePool: Address
  depositor: Hex
  recipient: Hex
  /** The token the call takes; undefined for a native deposit, which takes the wrapped token. */
  inputToken?: Hex
  outputToken: Hex
  amount: bigint
  outputAmount: bigint
  destinationChainId: bigint
  message: Hex
  swap?: { minOut: bigint; submissionFee: bigint }
}

/** A handler call that moves a token: a drain moves all it holds, `amount` undefined. */
interface Payout {
  token: Address
  to: Address
  amount?: bigint
}

function refuse(check: string, detail: string, cause?: unknown): never {
  throw new WalletError("bridge.quoteFailed", `Across quote ${detail}`, {
    data: { check },
    ...(cause !== undefined && { cause }),
  })
}

/** Decodes untrusted calldata, refusing it under `check` if it does not decode. */
function decoded<T>(check: string, read: () => T): T {
  try {
    return read()
  } catch (e) {
    if (e instanceof WalletError) throw e
    return refuse(check, "sent calldata that does not decode", e)
  }
}

/** A 20-byte address or a bytes32 that holds one, compared without case. */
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
      const [spokePool, depositor, recipient, , amount, outputToken, outputAmount, chain] = args
      return {
        spokePool,
        depositor,
        recipient,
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
          submissionFee: submissionFees.amount,
        },
      }
    }
  }
}

/**
 * That the deposit pays the request's recipient at least `landing` of its output token: directly,
 * or through the MulticallHandler, whose first call moving that token must pay the recipient.
 */
function checkDelivery(
  deposit: AcrossDeposit,
  request: BridgeInQuoteRequest,
  handler: Address | undefined,
  landing: bigint,
) {
  if (deposit.message === "0x") {
    if (!names(deposit.recipient, request.recipient)) refuse("recipient", "pays someone else")
    if (!names(deposit.outputToken, request.outputToken))
      refuse("outputToken", "lands another token")
    if (deposit.outputAmount < landing) refuse("outputAmount", "lands less than quoted")
    return
  }
  if (!handler || !names(deposit.recipient, handler))
    refuse("recipient", "pays an unknown contract")
  const payouts = decoded("message", () => {
    const [{ calls, fallbackRecipient }] = decodeAbiParameters(INSTRUCTIONS, deposit.message)
    if (!isAddressEqual(fallbackRecipient, zeroAddress)) {
      if (!isAddressEqual(fallbackRecipient, request.recipient))
        refuse("message", "falls back to someone else")
    }
    return calls.flatMap(({ target, callData }): Payout[] => {
      const selector = size(callData) >= 4 ? slice(callData, 0, 4) : "0x"
      if (selector === DRAIN && isAddressEqual(target, handler)) {
        const [token, to] = decodeAbiParameters(
          parseAbiParameters("address, address"),
          slice(callData, 4),
        )
        return [{ token, to }]
      }
      if (selector === TRANSFER) {
        const [to, amount] = decodeAbiParameters(
          parseAbiParameters("address, uint256"),
          slice(callData, 4),
        )
        return [{ token: target, to, amount }]
      }
      return []
    })
  })
  const payout = payouts.find((p) => isAddressEqual(p.token, request.outputToken))
  if (!payout || !isAddressEqual(payout.to, request.recipient))
    refuse("message", "does not pay the recipient")
  if (payout.amount !== undefined && payout.amount < landing)
    refuse("message", "pays less than quoted")
}

/**
 * That an origin swap may return no less than the quote allows. The body names no swap step, so the
 * bound is the input less the expected fee, which already nets the swap's impact and the bridge
 * fee, scaled by the quote's own slippage (`minOutputAmount` over `expectedOutputAmount`). It reads
 * input-token units as the bridged token's, so it holds for swaps between tokens of equal decimals.
 * The periphery reverts below this minimum, and the fill's `outputAmount` only scales up from the
 * quoted one, so the minimum is all the swap can lose.
 */
function checkSwapOut(minOut: bigint, body: AcrossSwapApproval) {
  const expected = BigInt(body.expectedOutputAmount)
  const least = BigInt(body.minOutputAmount ?? body.expectedOutputAmount)
  const net = BigInt(body.inputAmount) - BigInt(body.fees.total.amount)
  if (minOut * expected < net * least) refuse("minSwapOut", "lets its swap return too little")
}

/**
 * Refuses a quote whose calls do anything but bridge the request: approvals of the input token to
 * the bridge call alone, a call to a listed Across contract with the value it takes, and a deposit
 * from the depositor, to the destination, of a quoted amount, that pays the recipient.
 */
function checkQuote(
  request: BridgeInQuoteRequest,
  body: AcrossSwapApproval,
  contracts: AcrossContracts,
  landing: bigint,
) {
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
  if (deposit.swap) {
    if (deposit.swap.submissionFee !== 0n) refuse("fee", "charges a submission fee")
    checkSwapOut(deposit.swap.minOut, body)
  }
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
}

/** Across's error body. Its amounts are only in `message`, which is never parsed. */
interface AcrossError {
  code?: string
  message?: string
}

/** Across's Swap API. A quote's `outputAmount` is the least the recipient receives. */
export class AcrossBridgeIn implements BridgeInProvider, BridgeInDepositLookup {
  private tokens?: Promise<AcrossToken[]>

  constructor(
    private readonly apiUrl: string,
    private readonly contracts: AcrossContracts,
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
    checkQuote(request, body, this.contracts, outputAmount)
    const pull = BigInt(body.maxInputAmount ?? body.inputAmount)
    // Across asks for an unlimited allowance; this grants only what the bridge call may pull.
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
      const { code, message } = (await response.json().catch(() => ({}))) as AcrossError
      const status = String(response.status)
      throw new WalletError(
        code === "AMOUNT_TOO_LOW" ? "bridge.belowFee" : "unknown",
        `Across ${name} returned ${status}${message ? `: ${message}` : ""}`,
        { data: { status, message: message ?? "" } },
      )
    }
    return response.json()
  }
}
