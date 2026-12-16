import { describe, expect, it } from "vitest"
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
import {
  AcrossBridgeIn,
  type AcrossContracts,
  type TokenDecimals,
} from "../../../src/core/services/crossChain/acrossBridgeIn"
import type { BridgeInQuoteRequest } from "../../../src/core/services/crossChain/types"
import { WalletError } from "../../../src/engine/errors"
import {
  BRIDGED,
  CONTRACTS,
  DECIMALS,
  HANDLER,
  PERIPHERY,
  SPOKE_POOL,
  decimalsOf,
  request,
  respond,
} from "../../__test-helpers__/acrossQuote"

/** Across's contracts as the wallet's counterparty: the calls a quote's bridge transaction makes. */
const ACROSS = parseAbi([
  "function deposit(bytes32 depositor, bytes32 recipient, bytes32 inputToken, bytes32 outputToken, uint256 inputAmount, uint256 outputAmount, uint256 destinationChainId, bytes32 exclusiveRelayer, uint32 quoteTimestamp, uint32 fillDeadline, uint32 exclusivityParameter, bytes message)",
  "function depositNative(address spokePool, address depositor, bytes32 recipient, address inputToken, uint256 inputAmount, bytes32 outputToken, uint256 outputAmount, uint256 destinationChainId, bytes32 exclusiveRelayer, uint32 quoteTimestamp, uint32 fillDeadline, uint32 exclusivityParameter, bytes message)",
  "struct Fees { uint256 amount; address recipient; }",
  "struct BaseDepositData { address inputToken; bytes32 outputToken; uint256 outputAmount; address depositor; bytes32 recipient; uint256 destinationChainId; bytes32 exclusiveRelayer; uint32 quoteTimestamp; uint32 fillDeadline; uint32 exclusivityParameter; bytes message; }",
  "struct SwapAndDepositData { Fees submissionFees; BaseDepositData depositData; address swapToken; address exchange; uint8 transferType; uint256 swapTokenAmount; uint256 minExpectedInputTokenAmount; bytes routerCalldata; bool enableProportionalAdjustment; address spokePool; uint256 nonce; }",
  "function swapAndBridge(SwapAndDepositData swapAndDepositData)",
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
  const withCall = (data: Hex, swapTx: object = {}) => ({
    ...quoteFixture,
    swapTx: { ...quoteFixture.swapTx, data, ...swapTx },
  })
  const swapAndBridge = (
    o: {
      fee?: bigint
      spokePool?: Address
      minOut?: bigint
      bridged?: Address
      recipient?: Address
      message?: Hex
    } = {},
  ) =>
    encodeFunctionData({
      abi: ACROSS,
      functionName: "swapAndBridge",
      args: [
        {
          submissionFees: { amount: o.fee ?? 0n, recipient: zeroAddress },
          depositData: {
            inputToken: o.bridged ?? BRIDGED,
            outputToken: word(request.outputToken),
            outputAmount: 5_000_000n,
            depositor: request.depositor,
            recipient: word(o.recipient ?? request.recipient),
            destinationChainId: 11155111n,
            exclusiveRelayer: pad("0x00", { size: 32 }),
            quoteTimestamp: 1,
            fillDeadline: 2,
            exclusivityParameter: 0,
            message: o.message ?? "0x",
          },
          swapToken: request.inputToken,
          exchange: `0x${"e0".repeat(20)}`,
          transferType: 0,
          swapTokenAmount: 5_025_000n,
          minExpectedInputTokenAmount: o.minOut ?? 5_000_000n,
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
          word(request.recipient),
          WETH,
          5_025_000n,
          word(request.outputToken),
          5_000_000n,
          11155111n,
          pad("0x00", { size: 32 }),
          1,
          2,
          0,
          o.message ?? "0x",
        ],
      }),
    },
  })

  const quoted = (body: unknown, contracts = CONTRACTS, req = request, decimals = DECIMALS) =>
    new AcrossBridgeIn("https://a", contracts, decimals, respond(200, body)).quote(req)
  const checkOf = (body: unknown, contracts = CONTRACTS, req = request, decimals = DECIMALS) =>
    quoted(body, contracts, req, decimals).then(
      () => undefined,
      (e: unknown) =>
        e instanceof WalletError && e.code === "bridge.quoteFailed" ? e.data?.check : e,
    )

  /** The bridged token at 18 decimals: an origin swap's minimum of 5 lands 5 of a 6-decimal token. */
  const BRIDGED_18 = decimalsOf([BRIDGED])
  const FIVE_18 = 5n * 10n ** 18n

  it.each<[string, unknown, BridgeInQuoteRequest?, TokenDecimals?]>([
    ["a SpokePool deposit to the recipient", quoteFixture],
    ["an origin swap whose minimum covers what lands", periphery(swapAndBridge())],
    [
      "an origin swap from an 18-decimal bridged token to a 6-decimal landing",
      periphery(swapAndBridge({ minOut: FIVE_18 })),
      request,
      BRIDGED_18,
    ],
    ["a native deposit worth the most it may pull", native(), nativeRequest],
  ])("passes %s", async (_, body, req = request, decimals = DECIMALS) => {
    await expect(quoted(body, CONTRACTS, req, decimals)).resolves.toBeDefined()
  })

  it("names what an origin swap or a native deposit bridges, and Across refunds", async () => {
    const steps = (bridge: object) => ({ steps: { bridge } })
    const swapped = (inputAmount?: string) =>
      quoted({ ...periphery(swapAndBridge()), ...steps({ inputAmount, tokenIn: { symbol: "X" } }) })
    expect((await swapped("5010000")).bridged).toEqual({
      symbol: "USDC",
      amount: 5_010_000n,
      decimals: 6,
    })
    expect((await swapped("4000000")).bridged?.amount).toBe(5_000_000n)
    expect((await swapped()).bridged?.amount).toBe(5_000_000n)
    const wrapped = await quoted(
      { ...native(), ...steps({ tokenIn: { symbol: "WETH" } }) },
      CONTRACTS,
      nativeRequest,
      decimalsOf([WETH]),
    )
    expect(wrapped.bridged).toEqual({
      symbol: "WETH",
      amount: 5_025_000n,
      decimals: 18,
      wrapped: true,
    })
    expect(await quoted(native(), CONTRACTS, nativeRequest)).not.toHaveProperty("bridged")
    expect(
      await quoted({ ...quoteFixture, ...steps({ tokenIn: { symbol: "USDC" } }) }),
    ).not.toHaveProperty("bridged")
  })

  const approval = (to: string, data: Hex) => ({
    ...quoteFixture,
    approvalTxns: [{ ...quoteFixture.approvalTxns[0], to, data }],
  })
  const approve = (spender: Address) =>
    encodeFunctionData({ abi: erc20Abi, functionName: "approve", args: [spender, 1n] })

  it.each<[string, string, unknown, AcrossContracts?, BridgeInQuoteRequest?, TokenDecimals?]>([
    [
      "a call on another chain",
      "chain",
      { ...quoteFixture, swapTx: { ...quoteFixture.swapTx, chainId: 1 } },
    ],
    [
      "a chain with no listed contracts",
      "target",
      quoteFixture,
      { ...CONTRACTS, origin: new Map() },
    ],
    ["an unlisted bridge call", "target", withCall(quoteFixture.swapTx.data as Hex, { to: OTHER })],
    ["an approval of another token", "approval", approval(OTHER, approve(SPOKE_POOL))],
    ["an approval to another spender", "approval", approval(request.inputToken, approve(OTHER))],
    [
      "a transfer as an approval",
      "approval",
      approval(
        request.inputToken,
        encodeFunctionData({ abi: erc20Abi, functionName: "transfer", args: [OTHER, 1n] }),
      ),
    ],
    [
      "value on a token deposit",
      "value",
      withCall(quoteFixture.swapTx.data as Hex, { value: "1" }),
    ],
    [
      "a native deposit short of the most it may pull",
      "value",
      native({ value: "5025000" }),
      CONTRACTS,
      nativeRequest,
    ],
    ["a call that is not a deposit", "call", withCall(approve(OTHER))],
    ["a refund to someone else", "depositor", withCall(deposit({ ...plain, depositor: OTHER }))],
    ["another destination", "destination", withCall(deposit({ ...plain, destinationChainId: 1n }))],
    ["more than it may pull", "amount", withCall(deposit({ ...plain, inputAmount: 5_025_001n }))],
    ["less than quoted", "amount", withCall(deposit({ ...plain, inputAmount: 5_024_999n }))],
    ["another input token", "inputToken", withCall(deposit({ ...plain, inputToken: OTHER }))],
    ["another recipient", "recipient", withCall(deposit({ ...plain, recipient: OTHER }))],
    ["another output token", "outputToken", withCall(deposit({ ...plain, outputToken: OTHER }))],
    [
      "a fill short of what lands",
      "outputAmount",
      withCall(deposit({ ...plain, outputAmount: 4_999_999n })),
    ],
    [
      "a message to the recipient itself",
      "recipient",
      withCall(deposit({ ...plain, message: "0x1234" })),
    ],
    [
      "a native deposit with a message to the recipient",
      "recipient",
      native({ message: "0x1234" }),
      CONTRACTS,
      nativeRequest,
    ],
    ["a swap into an unlisted SpokePool", "target", periphery(swapAndBridge({ spokePool: OTHER }))],
    ["a swap that charges a submission fee", "fee", periphery(swapAndBridge({ fee: 1n }))],
    [
      "a swap that may return less than lands",
      "minSwapOut",
      periphery(swapAndBridge({ minOut: 4_999_999n })),
    ],
    [
      "a swap whose 18-decimal minimum scales to less than lands",
      "minSwapOut",
      periphery(swapAndBridge({ minOut: FIVE_18 - 1n })),
      CONTRACTS,
      request,
      BRIDGED_18,
    ],
    [
      "a swap that bridges an unlisted token, even of the landing's decimals",
      "bridgedToken",
      periphery(swapAndBridge({ bridged: OTHER })),
    ],
    [
      "a swap landing a symbol the origin chain does not list",
      "bridgedToken",
      periphery(swapAndBridge()),
      CONTRACTS,
      { ...request, outputSymbol: "USDT" },
    ],
  ])(
    "refuses %s",
    async (_, check, body, contracts = CONTRACTS, req = request, decimals = DECIMALS) => {
      expect(await checkOf(body, contracts, req, decimals)).toBe(check)
    },
  )

  describe("a deposit through the multicall handler", () => {
    const METADATA = `0x${"bf".repeat(20)}` as Address
    const ACROSS_FEES = `0x${"ac".repeat(20)}` as Address
    const HANDLER_ABI = parseAbi([
      "function drainLeftoverTokens(address token, address destination)",
      "function makeCallWithBalance(address target, bytes callData, uint256 value, (address token, uint256 offset)[] replacement)",
      "function emitData(bytes data)",
    ])
    type Call = { target: Address; callData: Hex; value: bigint }
    const drain = (token: Address, to: Address): Call => ({
      target: HANDLER,
      callData: encodeFunctionData({
        abi: HANDLER_ABI,
        functionName: "drainLeftoverTokens",
        args: [token, to],
      }),
      value: 0n,
    })
    const onToken = (data: Hex, token = request.outputToken): Call => ({
      target: token,
      callData: data,
      value: 0n,
    })
    const emit: Call = {
      target: METADATA,
      callData: encodeFunctionData({
        abi: HANDLER_ABI,
        functionName: "emitData",
        args: ["0x1234"],
      }),
      value: 0n,
    }
    const message = (calls: Call[], fallbackRecipient: Address = zeroAddress) =>
      encodeAbiParameters(
        parseAbiParameters(
          "((address target, bytes callData, uint256 value)[] calls, address fallbackRecipient)",
        ),
        [{ calls, fallbackRecipient }],
      )
    /** Across's exact-input shape: the landing drained to the recipient twice, two metadata calls. */
    const live = [
      drain(request.outputToken, request.recipient),
      drain(request.outputToken, request.recipient),
      emit,
      emit,
    ]
    const viaHandler = (calls: Call[], o: { fallback?: Address; recipient?: Address } = {}) =>
      periphery(
        swapAndBridge({ recipient: o.recipient ?? HANDLER, message: message(calls, o.fallback) }),
      )

    it.each<[string, unknown]>([
      ["Across's exact-input message", viaHandler(live)],
      [
        "a transfer of the landing to the recipient before the drain",
        viaHandler([
          onToken(
            encodeFunctionData({
              abi: erc20Abi,
              functionName: "transfer",
              args: [request.recipient, 1n],
            }),
          ),
          ...live,
        ]),
      ],
      ["a drain of another token to anyone", viaHandler([...live, drain(OTHER, ACROSS_FEES)])],
      ["a fallback to the recipient", viaHandler(live, { fallback: request.recipient })],
      [
        "a message on a SpokePool deposit",
        withCall(deposit({ ...plain, recipient: HANDLER, message: message(live) })),
      ],
    ])("passes %s", async (_, body) => {
      await expect(quoted(body)).resolves.toBeDefined()
    })

    it.each<[string, string, unknown, AcrossContracts?]>([
      [
        "Across's exact-output message, which drains the surplus to Across",
        "message",
        viaHandler([
          onToken(
            encodeFunctionData({
              abi: erc20Abi,
              functionName: "transfer",
              args: [request.recipient, 5_000_000n],
            }),
          ),
          drain(request.outputToken, ACROSS_FEES),
          emit,
        ]),
      ],
      ["a message that only emits data", "message", viaHandler([emit, emit])],
      [
        "a transfer to the recipient with no drain",
        "message",
        viaHandler([
          onToken(
            encodeFunctionData({
              abi: erc20Abi,
              functionName: "transfer",
              args: [request.recipient, 1n],
            }),
          ),
          emit,
        ]),
      ],
      [
        "a drain of another token only",
        "message",
        viaHandler([drain(OTHER, request.recipient), emit]),
      ],
      [
        "a transfer of the landing elsewhere",
        "message",
        viaHandler([
          onToken(
            encodeFunctionData({ abi: erc20Abi, functionName: "transfer", args: [OTHER, 1n] }),
          ),
          ...live,
        ]),
      ],
      [
        "an approval of the landing",
        "message",
        viaHandler([
          onToken(
            encodeFunctionData({ abi: erc20Abi, functionName: "approve", args: [OTHER, 1n] }),
          ),
          ...live,
        ]),
      ],
      [
        "a drain of the landing elsewhere",
        "message",
        viaHandler([...live, drain(request.outputToken, OTHER)]),
      ],
      [
        "a handler call that spends its balance",
        "message",
        viaHandler([
          {
            target: HANDLER,
            callData: encodeFunctionData({
              abi: HANDLER_ABI,
              functionName: "makeCallWithBalance",
              args: [OTHER, "0x", 0n, [{ token: request.outputToken, offset: 0n }]],
            }),
            value: 0n,
          },
          ...live,
        ]),
      ],
      ["a fallback to someone else", "message", viaHandler(live, { fallback: OTHER })],
      ["a call that carries value", "message", viaHandler([...live, { ...emit, value: 1n }])],
      ["a message paid to another contract", "recipient", viaHandler(live, { recipient: OTHER })],
      [
        "a message with no handler in the profile",
        "recipient",
        viaHandler(live),
        { ...CONTRACTS, multicallHandler: undefined },
      ],
      [
        "a message that does not decode",
        "message",
        periphery(swapAndBridge({ recipient: HANDLER, message: "0x1234" })),
      ],
    ])("refuses %s", async (_, check, body, contracts = CONTRACTS) => {
      expect(await checkOf(body, contracts)).toBe(check)
    })
  })

  describe("native ether out", () => {
    /** The L1 WETH a native fill carries, which the SpokePool unwraps for a recipient with no code. */
    const L1_WETH = `0x${"e7".repeat(20)}` as Address
    const etherOut: BridgeInQuoteRequest = {
      ...nativeRequest,
      outputToken: zeroAddress,
      outputSymbol: "ETH",
      filledAs: L1_WETH,
    }
    const filled = (o: { outputToken?: Address; recipient?: Address; message?: Hex } = {}) => {
      const body = native({ message: o.message })
      const { args } = decodeFunctionData({ abi: ACROSS, data: body.swapTx.data as Hex })
      const next = [...args] as unknown[]
      next[2] = word(o.recipient ?? request.recipient)
      next[5] = word(o.outputToken ?? L1_WETH)
      return {
        ...body,
        swapTx: {
          ...body.swapTx,
          data: encodeFunctionData({
            abi: ACROSS,
            functionName: "depositNative",
            args: next as never,
          }),
        },
      }
    }

    it("passes a direct fill of the wrapped token", async () => {
      expect(await checkOf(filled(), CONTRACTS, etherOut)).toBeUndefined()
    })

    it.each<[string, string, unknown, BridgeInQuoteRequest?]>([
      ["a fill of another token", "outputToken", filled({ outputToken: OTHER })],
      [
        "a request that names no wrapped token",
        "outputToken",
        filled(),
        { ...etherOut, filledAs: undefined },
      ],
      ["a fill through the handler", "message", filled({ recipient: HANDLER, message: "0x1234" })],
      ["a fill to someone else", "recipient", filled({ recipient: OTHER })],
    ])("refuses %s", async (_, check, body, req = etherOut) => {
      expect(await checkOf(body, CONTRACTS, req)).toBe(check)
    })
  })

  it("fails a quote whose swap's decimals do not read", async () => {
    const unread: TokenDecimals = () => Promise.reject(new Error("rpc down"))
    await expect(
      quoted(periphery(swapAndBridge()), CONTRACTS, request, unread),
    ).rejects.toMatchObject({
      code: "bridge.quoteFailed",
    })
  })
})
