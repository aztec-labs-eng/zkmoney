/** Reading a sell order from Transak's widget messages, and the amount the demo withdraws for it. */
import { describe, expect, it } from "vitest"
import { getAddress } from "viem"
import { demoWithdrawAmount, parseTransakOrderEvent } from "../../../src/features/withdraw/transak"

const ORIGIN = "https://global-stg.transak.com"
const ADDRESS = "0x0732ef3536b1b3b735dbef97fa02abc97c78e329"
const ORDER = {
  id: "6c4c22c7-cc00-417f-920c-b8e6398ada5f",
  walletAddress: ADDRESS,
  cryptoCurrency: "ETH",
  network: "ethereum",
  cryptoAmount: 0.005,
  fiatAmount: 7.66,
  fiatCurrency: "EUR",
  totalFeeInFiat: 3.99,
}

describe("parseTransakOrderEvent", () => {
  it("reads the order from a nested wallet redirection", () => {
    const parsed = parseTransakOrderEvent(ORIGIN, {
      event_id: "TRANSAK_WALLET_REDIRECTION",
      data: { data: ORDER },
    })
    expect(parsed).toEqual({
      orderId: ORDER.id,
      depositAddress: getAddress(ADDRESS),
      cryptoAmount: 0.005,
      fiatAmount: 7.66,
      fiatCurrency: "EUR",
      totalFeeInFiat: 3.99,
    })
  })

  it("takes the address from the crypto payment data", () => {
    const { walletAddress: _, ...rest } = ORDER
    const parsed = parseTransakOrderEvent(ORIGIN, {
      eventId: "TRANSAK_ORDER_CREATED",
      data: { ...rest, cryptoPaymentData: { paymentAddress: ADDRESS } },
    })
    expect(parsed).toMatchObject({ depositAddress: getAddress(ADDRESS) })
  })

  it("ignores other origins, non-events and events with no order", () => {
    expect(parseTransakOrderEvent("https://evil.example", { event_id: "X", data: ORDER })).toBe(
      undefined,
    )
    expect(parseTransakOrderEvent(ORIGIN, { data: ORDER })).toBe(undefined)
    expect(parseTransakOrderEvent(ORIGIN, { event_id: "TRANSAK_WIDGET_OPEN", data: {} })).toBe(
      undefined,
    )
  })

  it("flags a redirection it cannot pay", () => {
    const redirect = (data: object) =>
      parseTransakOrderEvent(ORIGIN, { event_id: "WALLET_REDIRECTION", data })
    expect(redirect({ ...ORDER, walletAddress: "not-an-address" })).toBe("incomplete")
    expect(redirect({ ...ORDER, id: undefined })).toBe("incomplete")
    expect(redirect({ ...ORDER, cryptoCurrency: "USDC" })).toBe("incomplete")
    expect(redirect({ ...ORDER, network: "polygon" })).toBe("incomplete")
  })
})

describe("demoWithdrawAmount", () => {
  it("is the payout plus the fee, to the cent", () => {
    const order = { orderId: ORDER.id, depositAddress: getAddress(ADDRESS), cryptoAmount: 0.005 }
    expect(demoWithdrawAmount({ ...order, fiatAmount: 7.66, totalFeeInFiat: 3.99 })).toBe("11.65")
    expect(demoWithdrawAmount({ ...order, fiatAmount: 5 })).toBe("5.00")
    expect(demoWithdrawAmount(order)).toBe(undefined)
  })
})
