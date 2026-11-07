import { describe, expect, it, vi } from "vitest"
import { decodeFunctionData, erc20Abi, type Hex } from "viem"
import quoteFixture from "../../fixtures/across/swapApprovalExactOutput.json"
import {
  acrossBelowFee,
  AcrossBridgeIn,
  createBridgeIn,
  FakeBridgeIn,
  type BridgeInQuoteRequest,
} from "../../../src/core/services/crossChain"

const request: BridgeInQuoteRequest = {
  originChainId: 84532,
  inputToken: "0x036CbD53842c5426634e7929541eC2318f3dCF7e",
  destinationChainId: 11155111,
  outputToken: "0x1c7D4B196Cb0C7B01d743Fbc6116a902379C7238",
  outputAmount: 5_000_000n,
  depositor: "0x000000000000000000000000000000000000dEaD",
  recipient: "0x000000000000000000000000000000000000bEEF",
}
const TX = `0x${"ab".repeat(32)}` as Hex
const FILL = `0x${"cd".repeat(32)}` as Hex

const respond = (status: number, body: unknown) =>
  vi.fn(async () => new Response(JSON.stringify(body), { status })) as unknown as typeof fetch

describe("AcrossBridgeIn", () => {
  it("asks for an exact output to the deposit address and signs approvals before the bridge", async () => {
    const fetchImpl = respond(200, quoteFixture)
    const quote = await new AcrossBridgeIn("https://across.example/api", fetchImpl).quote(request)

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
    const quote = await new AcrossBridgeIn("https://a", fetchImpl).quote({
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
      return new AcrossBridgeIn("https://a", respond(200, body)).quote(request)
    }
    expect((await priced("0.025")).feeUsd).toBe("0.025")
    expect(await priced("n/a")).not.toHaveProperty("feeUsd")
    expect(await priced("")).not.toHaveProperty("feeUsd")
    const unpriced = await new AcrossBridgeIn("https://a", respond(200, quoteFixture)).quote(request)
    expect(unpriced).not.toHaveProperty("feeUsd")
  })

  it("charges the fee ceiling that matches the least that lands, else the expected fee", async () => {
    const quoted = (fees: unknown) =>
      new AcrossBridgeIn("https://a", respond(200, { ...quoteFixture, fees })).quote(request)
    const total = { amount: "23407", amountUsd: "0.0234" }
    const ceiling = await quoted({ total, totalMax: { amount: "123337", amountUsd: "0.1233" } })
    expect(ceiling).toMatchObject({ fee: 123_337n, feeUsd: "0.1233" })
    expect(await quoted({ total })).toMatchObject({ fee: 23_407n, feeUsd: "0.0234" })
  })

  it("names no expiry when Across returns 0", async () => {
    const body = { ...quoteFixture, quoteExpiryTimestamp: 0 }
    const quote = await new AcrossBridgeIn("https://a", respond(200, body)).quote(request)
    expect(quote.expiresAt).toBeUndefined()
  })

  it("approves only what the bridge call may pull", async () => {
    const body = { ...quoteFixture, maxInputAmount: "5050000" }
    const quote = await new AcrossBridgeIn("https://a", respond(200, body)).quote(request)
    const { functionName, args } = decodeFunctionData({ abi: erc20Abi, data: quote.txs[0].data })
    expect(functionName).toBe("approve")
    expect(args).toEqual([quoteFixture.swapTx.to, 5_050_000n])
    expect(quote.maxInputAmount).toBe(5_050_000n)
  })

  it("refuses a quote that would land less than asked", async () => {
    const short = { ...quoteFixture, expectedOutputAmount: "4999999" }
    await expect(new AcrossBridgeIn("https://a", respond(200, short)).quote(request)).rejects.toThrow(/short/)
  })

  it.each([
    [404, { error: "DepositNotFoundException" }, undefined],
    [200, { status: "pending" }, { status: "pending" }],
    [200, { status: "slowFillRequested" }, { status: "pending" }],
    [200, { status: "filled", fillTx: FILL }, { status: "filled", fillTxHash: FILL }],
    [200, { status: "refunded", depositRefundTxHash: FILL }, { status: "refunded", refundTxHash: FILL }],
    [200, { status: "expired" }, { status: "expired" }],
  ])("maps a %i %j status", async (code, body, expected) => {
    expect(await new AcrossBridgeIn("https://a", respond(code, body)).status(84532, TX)).toEqual(expected)
  })

  it("reads a deposit by its id, with its origin hash", async () => {
    const fetchImpl = respond(200, { status: "filled", fillTx: FILL, depositTxHash: TX })
    expect(await new AcrossBridgeIn("https://a", fetchImpl).statusById(56, "1271856")).toEqual({
      originTxHash: TX,
      status: { status: "filled", fillTxHash: FILL },
    })
    const url = new URL(vi.mocked(fetchImpl).mock.calls[0][0] as string)
    expect(url.pathname).toBe("/deposit/status")
    expect(Object.fromEntries(url.searchParams)).toEqual({ originChainId: "56", depositId: "1271856" })
  })

  it("knows no deposit Across has not indexed, and fails one with no origin hash", async () => {
    const missing = respond(404, { error: "DepositNotFoundException" })
    expect(await new AcrossBridgeIn("https://a", missing).statusById(56, "1")).toBeUndefined()
    const bare = respond(200, { status: "pending" })
    await expect(new AcrossBridgeIn("https://a", bare).statusById(56, "1")).rejects.toThrow()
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
    const across = new AcrossBridgeIn("https://a", fetchImpl)
    expect(await across.token(8453, USDC)).toEqual({ symbol: "USDC", decimals: 6 })
    expect(await across.token(8453, USDC.toLowerCase() as Hex)).toEqual({ symbol: "USDC", decimals: 6 })
    expect(fetchImpl).toHaveBeenCalledTimes(1)
    expect(new URL(vi.mocked(fetchImpl).mock.calls[0][0] as string).pathname).toBe("/token-list")
  })

  it("knows no token Across does not list on that chain", async () => {
    const across = new AcrossBridgeIn("https://a", respond(200, list))
    expect(await across.token(8453, `0x${"ee".repeat(20)}`)).toBeUndefined()
    expect(await across.token(10, USDC)).toBeUndefined()
  })

  it("fetches the list again after a failed fetch", async () => {
    const fetchImpl = vi
      .fn()
      .mockResolvedValueOnce(new Response("{}", { status: 429 }))
      .mockResolvedValue(new Response(JSON.stringify(list), { status: 200 })) as unknown as typeof fetch
    const across = new AcrossBridgeIn("https://a", fetchImpl)
    await expect(across.token(8453, USDC)).rejects.toThrow("429")
    expect(await across.token(8453, USDC)).toEqual({ symbol: "USDC", decimals: 6 })
    expect(fetchImpl).toHaveBeenCalledTimes(2)
  })
})

describe("createBridgeIn", () => {
  it("builds the profile's provider and none for one this build lacks", () => {
    expect(createBridgeIn({ provider: "across", apiUrl: "https://a" })).toBeInstanceOf(AcrossBridgeIn)
    expect(createBridgeIn({ provider: "fake", fill: async () => FILL })).toBeInstanceOf(FakeBridgeIn)
    expect(createBridgeIn({ provider: "lifi" })).toBeUndefined()
  })

  it("fills a fake bridge-in once, through the caller", async () => {
    const fill = vi.fn(async () => FILL)
    const fake = new FakeBridgeIn(fill)
    expect(await fake.status(84532, TX)).toEqual({ status: "filled", fillTxHash: FILL })
    expect(await fake.status(84532, TX)).toEqual({ status: "filled", fillTxHash: FILL })
    expect(fill).toHaveBeenCalledTimes(1)
  })
})

describe("acrossBelowFee", () => {
  it("reads the amount and the fee Across names in refusing an amount under its fees", () => {
    const e = new Error(
      "Across quote returned 400: Failed to fetch swap quote: Bridge amount 3000000 is too low to cover bridge fees 3313944",
    )
    expect(acrossBelowFee(e)).toEqual({ amount: 3_000_000n, fee: 3_313_944n })
  })

  it("leaves any other failure alone", () => {
    expect(acrossBelowFee(new Error("Across quote returned 500"))).toBeUndefined()
    expect(acrossBelowFee(undefined)).toBeUndefined()
  })
})
