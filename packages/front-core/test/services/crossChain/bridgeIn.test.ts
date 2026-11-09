import { describe, expect, it, vi } from "vitest"
import {
  decodeFunctionData,
  encodeAbiParameters,
  encodeFunctionData,
  erc20Abi,
  pad,
  parseAbi,
  parseAbiParameters,
  zeroAddress,
  type Address,
  type Hex,
} from "viem"
import quoteFixture from "../../fixtures/across/swapApprovalExactOutput.json"
import { AcrossBridgeIn, type AcrossContracts } from "../../../src/core/services/crossChain/acrossBridgeIn"
import type { BridgeInQuoteRequest } from "../../../src/core/services/crossChain/types"
import { WalletError } from "../../../src/engine/errors"

const request: BridgeInQuoteRequest = {
  originChainId: 84532,
  inputToken: "0x036CbD53842c5426634e7929541eC2318f3dCF7e",
  destinationChainId: 11155111,
  outputToken: "0x1c7D4B196Cb0C7B01d743Fbc6116a902379C7238",
  outputAmount: 5_000_000n,
  depositor: "0x000000000000000000000000000000000000dEaD",
  recipient: "0x000000000000000000000000000000000000bEEF",
}
const SPOKE_POOL = quoteFixture.swapTx.to as Address
const PERIPHERY = `0x${"9e".repeat(20)}` as Address
const HANDLER = `0x${"4a".repeat(20)}` as Address
const CONTRACTS: AcrossContracts = {
  origin: new Map([[84532, [SPOKE_POOL, PERIPHERY]]]),
  multicallHandler: HANDLER,
}
const TX = `0x${"ab".repeat(32)}` as Hex
const FILL = `0x${"cd".repeat(32)}` as Hex

const respond = (status: number, body: unknown) =>
  vi.fn(async () => new Response(JSON.stringify(body), { status })) as unknown as typeof fetch

describe("AcrossBridgeIn", () => {
  it("asks for an exact output to the deposit address and signs approvals before the bridge", async () => {
    const fetchImpl = respond(200, quoteFixture)
    const quote = await new AcrossBridgeIn("https://across.example/api", CONTRACTS, fetchImpl).quote(request)

    const url = new URL(vi.mocked(fetchImpl).mock.calls[0][0] as string)
    expect(url.pathname).toBe("/api/swap/approval")
    expect(Object.fromEntries(url.searchParams)).toMatchObject({
      tradeType: "exactOutput",
      amount: "5000000",
      recipient: request.recipient,
      originChainId: "84532",
      destinationChainId: "11155111",
    })
    expect(quote).toMatchObject({ inputAmount: 5_025_000n, outputAmount: 5_000_000n, fee: 25_013n, fillSeconds: 10 })
    expect(quote.expiresAt).toBe(quoteFixture.quoteExpiryTimestamp * 1000)
    expect(quote.txs.map((tx) => tx.to)).toEqual([quoteFixture.approvalTxns[0].to, quoteFixture.swapTx.to])
  })

  it("asks for an exact input and quotes the least that lands", async () => {
    const fetchImpl = respond(200, { ...quoteFixture, minOutputAmount: "4990000" })
    const { outputAmount: _, ...rest } = request
    const quote = await new AcrossBridgeIn("https://a", CONTRACTS, fetchImpl).quote({
      ...rest,
      inputAmount: 5_025_000n,
    })
    const url = new URL(vi.mocked(fetchImpl).mock.calls[0][0] as string)
    expect(url.searchParams.get("tradeType")).toBe("exactInput")
    expect(url.searchParams.get("amount")).toBe("5025000")
    expect(quote.outputAmount).toBe(4_990_000n)
  })

  it("prices the fee in dollars where Across does, and only as a number", async () => {
    const priced = (amountUsd: unknown) => {
      const body = { ...quoteFixture, fees: { total: { amount: "25013", amountUsd } } }
      return new AcrossBridgeIn("https://a", CONTRACTS, respond(200, body)).quote(request)
    }
    expect((await priced("0.025")).feeUsd).toBe("0.025")
    expect(await priced("n/a")).not.toHaveProperty("feeUsd")
    expect(await priced("")).not.toHaveProperty("feeUsd")
    const unpriced = await new AcrossBridgeIn("https://a", CONTRACTS, respond(200, quoteFixture)).quote(request)
    expect(unpriced).not.toHaveProperty("feeUsd")
  })

  it("charges the fee ceiling that matches the least that lands, else the expected fee", async () => {
    const quoted = (fees: unknown) =>
      new AcrossBridgeIn("https://a", CONTRACTS, respond(200, { ...quoteFixture, fees })).quote(request)
    const total = { amount: "23407", amountUsd: "0.0234" }
    const ceiling = await quoted({ total, totalMax: { amount: "123337", amountUsd: "0.1233" } })
    expect(ceiling).toMatchObject({ fee: 123_337n, feeUsd: "0.1233" })
    expect(await quoted({ total })).toMatchObject({ fee: 23_407n, feeUsd: "0.0234" })
  })

  it("names no expiry when Across returns 0", async () => {
    const body = { ...quoteFixture, quoteExpiryTimestamp: 0 }
    const quote = await new AcrossBridgeIn("https://a", CONTRACTS, respond(200, body)).quote(request)
    expect(quote.expiresAt).toBeUndefined()
  })

  it("approves only what the bridge call may pull", async () => {
    const body = { ...quoteFixture, maxInputAmount: "5050000" }
    const quote = await new AcrossBridgeIn("https://a", CONTRACTS, respond(200, body)).quote(request)
    const { functionName, args } = decodeFunctionData({ abi: erc20Abi, data: quote.txs[0].data })
    expect(functionName).toBe("approve")
    expect(args).toEqual([quoteFixture.swapTx.to, 5_050_000n])
    expect(quote.maxInputAmount).toBe(5_050_000n)
  })

  it("refuses a quote that would land less than asked", async () => {
    const short = { ...quoteFixture, expectedOutputAmount: "4999999" }
    await expect(new AcrossBridgeIn("https://a", CONTRACTS, respond(200, short)).quote(request)).rejects.toThrow(/short/)
  })

  it.each([
    [404, { error: "DepositNotFoundException" }, undefined],
    [200, { status: "pending" }, { status: "pending" }],
    [200, { status: "slowFillRequested" }, { status: "pending" }],
    [200, { status: "filled", fillTx: FILL }, { status: "filled", fillTxHash: FILL }],
    [200, { status: "refunded", depositRefundTxHash: FILL }, { status: "refunded", refundTxHash: FILL }],
    [200, { status: "expired" }, { status: "expired" }],
  ])("maps a %i %j status", async (code, body, expected) => {
    expect(await new AcrossBridgeIn("https://a", CONTRACTS, respond(code, body)).status(84532, TX)).toEqual(expected)
  })

  it("reads a deposit by its id, with its origin hash", async () => {
    const fetchImpl = respond(200, { status: "filled", fillTx: FILL, depositTxHash: TX })
    expect(await new AcrossBridgeIn("https://a", CONTRACTS, fetchImpl).statusById(56, "1271856")).toEqual({
      originTxHash: TX,
      status: { status: "filled", fillTxHash: FILL },
    })
    const url = new URL(vi.mocked(fetchImpl).mock.calls[0][0] as string)
    expect(url.pathname).toBe("/deposit/status")
    expect(Object.fromEntries(url.searchParams)).toEqual({ originChainId: "56", depositId: "1271856" })
  })

  it("knows no deposit Across has not indexed, and fails one with no origin hash", async () => {
    const missing = respond(404, { error: "DepositNotFoundException" })
    expect(await new AcrossBridgeIn("https://a", CONTRACTS, missing).statusById(56, "1")).toBeUndefined()
    const bare = respond(200, { status: "pending" })
    await expect(new AcrossBridgeIn("https://a", CONTRACTS, bare).statusById(56, "1")).rejects.toThrow()
  })
})

describe("AcrossBridgeIn token list", () => {
  const USDC = "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913"
  const list = [
    { symbol: "USDC", chainId: 8453, address: USDC, decimals: 6, name: "USD Coin", isNative: false },
    { symbol: "WETH", chainId: 8453, address: "0x4200000000000000000000000000000000000006", decimals: 18 },
    { symbol: "USDC", chainId: 1, address: "0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48", decimals: 6 },
  ]

  it("reads a token from Across's list, once per instance, without case", async () => {
    const fetchImpl = respond(200, list)
    const across = new AcrossBridgeIn("https://a", CONTRACTS, fetchImpl)
    expect(await across.token(8453, USDC)).toEqual({ symbol: "USDC", decimals: 6 })
    expect(await across.token(8453, USDC.toLowerCase() as Hex)).toEqual({ symbol: "USDC", decimals: 6 })
    expect(fetchImpl).toHaveBeenCalledTimes(1)
    expect(new URL(vi.mocked(fetchImpl).mock.calls[0][0] as string).pathname).toBe("/token-list")
  })

  it("knows no token Across does not list on that chain", async () => {
    const across = new AcrossBridgeIn("https://a", CONTRACTS, respond(200, list))
    expect(await across.token(8453, `0x${"ee".repeat(20)}`)).toBeUndefined()
    expect(await across.token(10, USDC)).toBeUndefined()
  })

  it("fetches the list again after a failed fetch", async () => {
    const fetchImpl = vi
      .fn()
      .mockResolvedValueOnce(new Response("{}", { status: 429 }))
      .mockResolvedValue(new Response(JSON.stringify(list), { status: 200 })) as unknown as typeof fetch
    const across = new AcrossBridgeIn("https://a", CONTRACTS, fetchImpl)
    await expect(across.token(8453, USDC)).rejects.toThrow("429")
    expect(await across.token(8453, USDC)).toEqual({ symbol: "USDC", decimals: 6 })
    expect(fetchImpl).toHaveBeenCalledTimes(2)
  })
})

describe("AcrossBridgeIn quote refusals", () => {
  const codeOf = (fetchImpl: typeof fetch) =>
    new AcrossBridgeIn("https://a", CONTRACTS, fetchImpl).quote(request).then(
      () => undefined,
      (e: unknown) => (e instanceof WalletError ? e.code : e),
    )

  it("names an amount under the fees by Across's code, and any other failure a failed quote", async () => {
    const tooLow = {
      type: "AcrossApiError",
      code: "AMOUNT_TOO_LOW",
      status: 400,
      message: "Failed to fetch swap quote: Bridge amount 1000 is too low to cover bridge fees 39556",
    }
    expect(await codeOf(respond(400, tooLow))).toBe("bridge.belowFee")
    expect(await codeOf(respond(500, { code: "UPSTREAM_HTTP_ERROR" }))).toBe("bridge.quoteFailed")
    const down = vi.fn(async () => Promise.reject(new TypeError("fetch failed")))
    expect(await codeOf(down as unknown as typeof fetch)).toBe("bridge.quoteFailed")
  })
})

/** Across's contracts as the wallet's counterparty: the calls a quote's bridge transaction makes. */
const ACROSS = parseAbi([
  "function deposit(bytes32 depositor, bytes32 recipient, bytes32 inputToken, bytes32 outputToken, uint256 inputAmount, uint256 outputAmount, uint256 destinationChainId, bytes32 exclusiveRelayer, uint32 quoteTimestamp, uint32 fillDeadline, uint32 exclusivityParameter, bytes message)",
  "function depositNative(address spokePool, address depositor, bytes32 recipient, address inputToken, uint256 inputAmount, bytes32 outputToken, uint256 outputAmount, uint256 destinationChainId, bytes32 exclusiveRelayer, uint32 quoteTimestamp, uint32 fillDeadline, uint32 exclusivityParameter, bytes message)",
  "struct Fees { uint256 amount; address recipient; }",
  "struct BaseDepositData { address inputToken; bytes32 outputToken; uint256 outputAmount; address depositor; bytes32 recipient; uint256 destinationChainId; bytes32 exclusiveRelayer; uint32 quoteTimestamp; uint32 fillDeadline; uint32 exclusivityParameter; bytes message; }",
  "struct SwapAndDepositData { Fees submissionFees; BaseDepositData depositData; address swapToken; address exchange; uint8 transferType; uint256 swapTokenAmount; uint256 minExpectedInputTokenAmount; bytes routerCalldata; bool enableProportionalAdjustment; address spokePool; uint256 nonce; }",
  "function swapAndBridge(SwapAndDepositData swapAndDepositData)",
  "function drainLeftoverTokens(address token, address destination)",
])

describe("AcrossBridgeIn quote checks", () => {
  const OTHER = `0x${"66".repeat(20)}` as Address
  const WETH = "0x4200000000000000000000000000000000000006" as Address
  const word = (a: Address) => pad(a, { size: 32 })

  interface Deposit {
    depositor: Address
    recipient: Address
    inputToken: Address
    outputToken: Address
    inputAmount: bigint
    outputAmount: bigint
    destinationChainId: bigint
    message: Hex
  }
  const plain: Deposit = {
    depositor: request.depositor,
    recipient: request.recipient,
    inputToken: request.inputToken,
    outputToken: request.outputToken,
    inputAmount: 5_025_000n,
    outputAmount: 5_000_000n,
    destinationChainId: 11155111n,
    message: "0x",
  }
  const deposit = (d: Deposit) =>
    encodeFunctionData({
      abi: ACROSS,
      functionName: "deposit",
      args: [
        word(d.depositor),
        word(d.recipient),
        word(d.inputToken),
        word(d.outputToken),
        d.inputAmount,
        d.outputAmount,
        d.destinationChainId,
        pad("0x00", { size: 32 }),
        1,
        2,
        0,
        d.message,
      ],
    })
  const handlerCall = (token: Address, to: Address) => ({
    target: HANDLER,
    callData: encodeFunctionData({ abi: ACROSS, functionName: "drainLeftoverTokens", args: [token, to] }),
    value: 0n,
  })
  const transferCall = (token: Address, to: Address, amount: bigint) => ({
    target: token,
    callData: encodeFunctionData({ abi: erc20Abi, functionName: "transfer", args: [to, amount] }),
    value: 0n,
  })
  const instructions = (
    calls: { target: Address; callData: Hex; value: bigint }[],
    fallbackRecipient: Address = request.recipient,
  ) =>
    encodeAbiParameters(
      parseAbiParameters("((address target, bytes callData, uint256 value)[] calls, address fallbackRecipient)"),
      [{ calls, fallbackRecipient }],
    )
  /** A route that swaps on arrival: the fill pays the handler, which pays the recipient. */
  const swapped = (calls = [handlerCall(request.outputToken, request.recipient)], fallback?: Address) => ({
    ...plain,
    recipient: HANDLER,
    outputToken: OTHER,
    message: instructions(calls, fallback),
  })
  const withCall = (data: Hex, swapTx: object = {}) => ({
    ...quoteFixture,
    swapTx: { ...quoteFixture.swapTx, data, ...swapTx },
  })
  /** The fixture's input less its expected fee: the least an origin swap may return. */
  const SWAP_OUT = 5_025_000n - 25_013n
  const swapAndBridge = (o: { fee?: bigint; spokePool?: Address; minOut?: bigint } = {}) =>
    encodeFunctionData({
      abi: ACROSS,
      functionName: "swapAndBridge",
      args: [
        {
          submissionFees: { amount: o.fee ?? 0n, recipient: zeroAddress },
          depositData: {
            inputToken: OTHER,
            outputToken: word(request.outputToken),
            outputAmount: 5_000_000n,
            depositor: request.depositor,
            recipient: word(request.recipient),
            destinationChainId: 11155111n,
            exclusiveRelayer: pad("0x00", { size: 32 }),
            quoteTimestamp: 1,
            fillDeadline: 2,
            exclusivityParameter: 0,
            message: "0x",
          },
          swapToken: request.inputToken,
          exchange: `0x${"e0".repeat(20)}`,
          transferType: 0,
          swapTokenAmount: 5_025_000n,
          minExpectedInputTokenAmount: o.minOut ?? SWAP_OUT,
          routerCalldata: "0x",
          enableProportionalAdjustment: true,
          spokePool: o.spokePool ?? SPOKE_POOL,
          nonce: 0n,
        },
      ],
    })
  const periphery = (data: Hex) => ({
    ...withCall(data, { to: PERIPHERY }),
    approvalTxns: [
      {
        ...quoteFixture.approvalTxns[0],
        data: encodeFunctionData({ abi: erc20Abi, functionName: "approve", args: [PERIPHERY, 1n] }),
      },
    ],
  })

  const { outputAmount: _, ...exactInput } = request
  const exactInputRequest: BridgeInQuoteRequest = { ...exactInput, inputAmount: 5_025_000n }
  /** An origin swap on a quote with 0.2% slippage; it may return 4_989_987.026 at least. */
  const slipped = (minOut: bigint) => ({
    ...periphery(swapAndBridge({ minOut })),
    minOutputAmount: "4990000",
  })

  const nativeRequest: BridgeInQuoteRequest = { ...request, inputToken: zeroAddress }
  const native = (o: { value?: string; message?: Hex } = {}) => ({
    ...quoteFixture,
    maxInputAmount: "5030000",
    approvalTxns: [],
    swapTx: {
      ...quoteFixture.swapTx,
      to: PERIPHERY,
      value: o.value ?? "5030000",
      data: encodeFunctionData({
        abi: ACROSS,
        functionName: "depositNative",
        args: [
          SPOKE_POOL,
          request.depositor,
          word(HANDLER),
          WETH,
          5_025_000n,
          word(OTHER),
          5_000_000n,
          11155111n,
          pad("0x00", { size: 32 }),
          1,
          2,
          0,
          o.message ?? instructions([handlerCall(request.outputToken, request.recipient)]),
        ],
      }),
    },
  })

  const quoted = (body: unknown, contracts = CONTRACTS, req = request) =>
    new AcrossBridgeIn("https://a", contracts, respond(200, body)).quote(req)
  const checkOf = (body: unknown, contracts = CONTRACTS, req = request) =>
    quoted(body, contracts, req).then(
      () => undefined,
      (e: unknown) =>
        e instanceof WalletError && e.code === "bridge.quoteFailed" ? e.data?.check : e,
    )

  it.each<[string, unknown, BridgeInQuoteRequest?]>([
    ["a SpokePool deposit to the recipient", quoteFixture],
    ["a deposit the handler pays on", withCall(deposit(swapped()))],
    [
      "an exact transfer of at least what lands",
      withCall(deposit(swapped([transferCall(request.outputToken, request.recipient, 5_000_000n)]))),
    ],
    ["an origin swap through the periphery", periphery(swapAndBridge())],
    ["an origin swap whose minimum keeps the quote's slippage", slipped(4_989_988n), exactInputRequest],
    ["a native deposit worth the most it may pull", native(), nativeRequest],
  ])("passes %s", async (_, body, req = request) => {
    await expect(quoted(body, CONTRACTS, req)).resolves.toBeDefined()
  })

  const approval = (to: string, data: Hex) => ({
    ...quoteFixture,
    approvalTxns: [{ ...quoteFixture.approvalTxns[0], to, data }],
  })
  const approve = (spender: Address) =>
    encodeFunctionData({ abi: erc20Abi, functionName: "approve", args: [spender, 1n] })

  it.each<[string, string, unknown, AcrossContracts?, BridgeInQuoteRequest?]>([
    ["a call on another chain", "chain", { ...quoteFixture, swapTx: { ...quoteFixture.swapTx, chainId: 1 } }],
    ["a chain with no listed contracts", "target", quoteFixture, { origin: new Map() }],
    ["an unlisted bridge call", "target", withCall(quoteFixture.swapTx.data as Hex, { to: OTHER })],
    ["an approval of another token", "approval", approval(OTHER, approve(SPOKE_POOL))],
    ["an approval to another spender", "approval", approval(request.inputToken, approve(OTHER))],
    [
      "a transfer as an approval",
      "approval",
      approval(request.inputToken, encodeFunctionData({ abi: erc20Abi, functionName: "transfer", args: [OTHER, 1n] })),
    ],
    ["value on a token deposit", "value", withCall(quoteFixture.swapTx.data as Hex, { value: "1" })],
    ["a native deposit short of the most it may pull", "value", native({ value: "5025000" }), CONTRACTS, nativeRequest],
    ["a call that is not a deposit", "call", withCall(approve(OTHER))],
    ["a refund to someone else", "depositor", withCall(deposit({ ...plain, depositor: OTHER }))],
    ["another destination", "destination", withCall(deposit({ ...plain, destinationChainId: 1n }))],
    ["more than it may pull", "amount", withCall(deposit({ ...plain, inputAmount: 5_025_001n }))],
    ["less than quoted", "amount", withCall(deposit({ ...plain, inputAmount: 5_024_999n }))],
    ["another input token", "inputToken", withCall(deposit({ ...plain, inputToken: OTHER }))],
    ["another recipient", "recipient", withCall(deposit({ ...plain, recipient: OTHER }))],
    ["another output token", "outputToken", withCall(deposit({ ...plain, outputToken: OTHER }))],
    ["a fill short of what lands", "outputAmount", withCall(deposit({ ...plain, outputAmount: 4_999_999n }))],
    ["a handler with none listed", "recipient", withCall(deposit(swapped())), { origin: CONTRACTS.origin }],
    [
      "a handler that pays someone else first",
      "message",
      withCall(
        deposit(swapped([handlerCall(request.outputToken, OTHER), handlerCall(request.outputToken, request.recipient)])),
      ),
    ],
    [
      "a handler that pays short",
      "message",
      withCall(deposit(swapped([transferCall(request.outputToken, request.recipient, 4_999_999n)]))),
    ],
    ["a handler that falls back to someone else", "message", withCall(deposit(swapped(undefined, OTHER)))],
    ["a message that does not decode", "message", withCall(deposit({ ...swapped(), message: "0x1234" }))],
    ["a swap into an unlisted SpokePool", "target", periphery(swapAndBridge({ spokePool: OTHER }))],
    ["a swap that charges a submission fee", "fee", periphery(swapAndBridge({ fee: 1n }))],
    ["a swap that may return less than its input net of fees", "minSwapOut", periphery(swapAndBridge({ minOut: SWAP_OUT - 1n }))],
    ["a swap that may slip more than the quote", "minSwapOut", slipped(4_989_987n), CONTRACTS, exactInputRequest],
  ])("refuses %s", async (_, check, body, contracts = CONTRACTS, req = request) => {
    expect(await checkOf(body, contracts, req)).toBe(check)
  })
})
