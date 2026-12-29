import { describe, expect, it, vi } from "vitest"
import { decodeFunctionData, erc20Abi, type Hex } from "viem"
import quoteFixture from "../../fixtures/across/swapApprovalExactOutput.json"
import { AcrossBridgeIn } from "../../../src/core/services/crossChain/acrossBridgeIn"
import { WalletError } from "../../../src/engine/errors"
import { CONTRACTS, DECIMALS, request, respond } from "../../__test-helpers__/acrossQuote"

const TX = `0x${"ab".repeat(32)}` as Hex
const FILL = `0x${"cd".repeat(32)}` as Hex

describe("AcrossBridgeIn", () => {
  it("asks for an exact output to the deposit address and signs approvals before the bridge", async () => {
    const fetchImpl = respond(200, quoteFixture)
    const quote = await new AcrossBridgeIn(
      "https://across.example/api",
      CONTRACTS,
      DECIMALS,
      fetchImpl,
    ).quote(request)

    const url = new URL(vi.mocked(fetchImpl).mock.calls[0][0] as string)
    expect(url.pathname).toBe("/api/swap/approval")
    expect(Object.fromEntries(url.searchParams)).toMatchObject({
      tradeType: "exactOutput",
      amount: "5000000",
      recipient: request.recipient,
      originChainId: "84532",
      destinationChainId: "11155111",
    })
    expect(quote).toMatchObject({
      inputAmount: 5_025_000n,
      outputAmount: 5_000_000n,
      fee: 25_013n,
      fillSeconds: 10,
    })
    expect(quote.expiresAt).toBe(quoteFixture.quoteExpiryTimestamp * 1000)
    expect(quote.txs.map((tx) => tx.to)).toEqual([
      quoteFixture.approvalTxns[0].to,
      quoteFixture.swapTx.to,
    ])
  })

  it("asks for an exact input and quotes the least that lands", async () => {
    const fetchImpl = respond(200, { ...quoteFixture, minOutputAmount: "4990000" })
    const { outputAmount: _, ...rest } = request
    const quote = await new AcrossBridgeIn("https://a", CONTRACTS, DECIMALS, fetchImpl).quote({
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
      return new AcrossBridgeIn("https://a", CONTRACTS, DECIMALS, respond(200, body)).quote(request)
    }
    expect((await priced("0.025")).feeUsd).toBe("0.025")
    expect(await priced("n/a")).not.toHaveProperty("feeUsd")
    expect(await priced("")).not.toHaveProperty("feeUsd")
    const unpriced = await new AcrossBridgeIn(
      "https://a",
      CONTRACTS,
      DECIMALS,
      respond(200, quoteFixture),
    ).quote(request)
    expect(unpriced).not.toHaveProperty("feeUsd")
  })

  it("charges the fee ceiling that matches the least that lands, else the expected fee", async () => {
    const quoted = (fees: unknown) =>
      new AcrossBridgeIn(
        "https://a",
        CONTRACTS,
        DECIMALS,
        respond(200, { ...quoteFixture, fees }),
      ).quote(request)
    const total = { amount: "23407", amountUsd: "0.0234" }
    const ceiling = await quoted({ total, totalMax: { amount: "123337", amountUsd: "0.1233" } })
    expect(ceiling).toMatchObject({ fee: 123_337n, feeUsd: "0.1233" })
    expect(await quoted({ total })).toMatchObject({ fee: 23_407n, feeUsd: "0.0234" })
  })

  it("names no expiry when Across returns 0", async () => {
    const body = { ...quoteFixture, quoteExpiryTimestamp: 0 }
    const quote = await new AcrossBridgeIn(
      "https://a",
      CONTRACTS,
      DECIMALS,
      respond(200, body),
    ).quote(request)
    expect(quote.expiresAt).toBeUndefined()
  })

  it("approves only what the bridge call may pull", async () => {
    const body = { ...quoteFixture, maxInputAmount: "5050000" }
    const quote = await new AcrossBridgeIn(
      "https://a",
      CONTRACTS,
      DECIMALS,
      respond(200, body),
    ).quote(request)
    const { functionName, args } = decodeFunctionData({ abi: erc20Abi, data: quote.txs[0].data })
    expect(functionName).toBe("approve")
    expect(args).toEqual([quoteFixture.swapTx.to, 5_050_000n])
    expect(quote.maxInputAmount).toBe(5_050_000n)
  })

  it("refuses a quote that would land less than asked", async () => {
    const short = { ...quoteFixture, expectedOutputAmount: "4999999" }
    await expect(
      new AcrossBridgeIn("https://a", CONTRACTS, DECIMALS, respond(200, short)).quote(request),
    ).rejects.toThrow(/short/)
  })

  it.each([
    [404, { error: "DepositNotFoundException" }, undefined],
    [200, { status: "pending" }, { status: "pending" }],
    [200, { status: "slowFillRequested" }, { status: "pending" }],
    [200, { status: "filled", fillTx: FILL }, { status: "filled", fillTxHash: FILL }],
    [
      200,
      { status: "refunded", depositRefundTxHash: FILL },
      { status: "refunded", refundTxHash: FILL },
    ],
    [200, { status: "expired" }, { status: "expired" }],
  ])("maps a %i %j status", async (code, body, expected) => {
    expect(
      await new AcrossBridgeIn("https://a", CONTRACTS, DECIMALS, respond(code, body)).status(
        84532,
        TX,
      ),
    ).toEqual(expected)
  })

  it("reads a deposit by its id, with its origin hash", async () => {
    const fetchImpl = respond(200, { status: "filled", fillTx: FILL, depositTxHash: TX })
    expect(
      await new AcrossBridgeIn("https://a", CONTRACTS, DECIMALS, fetchImpl).statusById(
        56,
        "1271856",
      ),
    ).toEqual({
      originTxHash: TX,
      status: { status: "filled", fillTxHash: FILL },
    })
    const url = new URL(vi.mocked(fetchImpl).mock.calls[0][0] as string)
    expect(url.pathname).toBe("/deposit/status")
    expect(Object.fromEntries(url.searchParams)).toEqual({
      originChainId: "56",
      depositId: "1271856",
    })
  })

  it("knows no deposit Across has not indexed, and fails one with no origin hash", async () => {
    const missing = respond(404, { error: "DepositNotFoundException" })
    expect(
      await new AcrossBridgeIn("https://a", CONTRACTS, DECIMALS, missing).statusById(56, "1"),
    ).toBeUndefined()
    const bare = respond(200, { status: "pending" })
    await expect(
      new AcrossBridgeIn("https://a", CONTRACTS, DECIMALS, bare).statusById(56, "1"),
    ).rejects.toMatchObject({
      code: "bridge.statusMalformed",
    })
  })

  it("fails a fill Across reports with no transaction", async () => {
    const bare = respond(200, { status: "filled" })
    await expect(
      new AcrossBridgeIn("https://a", CONTRACTS, DECIMALS, bare).status(84532, TX),
    ).rejects.toMatchObject({
      code: "bridge.statusMalformed",
    })
  })
})

describe("AcrossBridgeIn quote refusals", () => {
  const codeOf = (fetchImpl: typeof fetch) =>
    new AcrossBridgeIn("https://a", CONTRACTS, DECIMALS, fetchImpl).quote(request).then(
      () => undefined,
      (e: unknown) => (e instanceof WalletError ? e.code : e),
    )

  it("names an amount under the fees by Across's code, and any other failure a failed quote", async () => {
    const tooLow = {
      type: "AcrossApiError",
      code: "AMOUNT_TOO_LOW",
      status: 400,
      message:
        "Failed to fetch swap quote: Bridge amount 1000 is too low to cover bridge fees 39556",
    }
    expect(await codeOf(respond(400, tooLow))).toBe("bridge.belowFee")
    expect(await codeOf(respond(500, { code: "UPSTREAM_HTTP_ERROR" }))).toBe("bridge.quoteFailed")
    const down = vi.fn(async () => Promise.reject(new TypeError("fetch failed")))
    expect(await codeOf(down as unknown as typeof fetch)).toBe("bridge.quoteFailed")
  })
})
