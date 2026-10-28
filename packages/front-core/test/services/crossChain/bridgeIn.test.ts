import { describe, expect, it, vi } from "vitest"
import { decodeFunctionData, erc20Abi, type Hex } from "viem"
import quoteFixture from "../../fixtures/across/swapApprovalExactOutput.json"
import { InMemoryStorageAdapter } from "../../__test-helpers__/InMemoryStorageAdapter"
import {
  AcrossBridgeIn,
  BridgeInStorage,
  createBridgeIn,
  FakeBridgeIn,
  settleBridgeIns,
  type BridgeInProvider,
  type BridgeInQuoteRequest,
  type BridgeInRecord,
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

  it("approves only what the bridge call may pull", async () => {
    const body = { ...quoteFixture, maxInputAmount: "5050000" }
    const quote = await new AcrossBridgeIn("https://a", respond(200, body)).quote(request)
    const { functionName, args } = decodeFunctionData({ abi: erc20Abi, data: quote.txs[0].data })
    expect(functionName).toBe("approve")
    expect(args).toEqual([quoteFixture.swapTx.to, 5_050_000n])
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
})

describe("settleBridgeIns", () => {
  const record: BridgeInRecord = {
    originTxHash: TX,
    originChainId: 84532,
    depositor: request.depositor,
    recipient: request.recipient,
    symbol: "USDC",
    inputAmount: "5025000",
    outputAmount: "5000000",
    fee: "25013",
    status: "pending",
    startTime: 1,
  }
  const provider = (status: BridgeInProvider["status"]): BridgeInProvider => ({ quote: vi.fn(), status })

  it("records a fill once and leaves finished bridge-ins alone", async () => {
    const store = new BridgeInStorage(new InMemoryStorageAdapter())
    await store.put(record)
    const status = vi.fn(async () => ({ status: "filled" as const, fillTxHash: FILL }))

    expect(await settleBridgeIns(store, provider(status), () => 99)).toHaveLength(1)
    expect(store.get(TX)).toMatchObject({ status: "filled", fillTxHash: FILL, endTime: 99 })
    expect(await settleBridgeIns(store, provider(status))).toEqual([])
    expect(status).toHaveBeenCalledTimes(1)
  })

  it("keeps a bridge-in pending when the provider cannot be read", async () => {
    const store = new BridgeInStorage(new InMemoryStorageAdapter())
    await store.put(record)
    await settleBridgeIns(store, provider(async () => Promise.reject(new Error("down"))))
    expect(store.get(TX)?.status).toBe("pending")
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
