import { describe, expect, it } from "vitest"
import { PEER_METHODS, PEER_USDC, peerBuysToken, peerBuyUrl } from "../../../src/features/peer/peer"

const SIPA = "0x1111111111111111111111111111111111111111"

describe("peerBuysToken", () => {
  it("takes mainnet USDC in any case", () => {
    expect(peerBuysToken(1, PEER_USDC)).toBe(true)
    expect(peerBuysToken(1, PEER_USDC.toLowerCase())).toBe(true)
  })

  it("refuses another coin or another chain", () => {
    expect(peerBuysToken(1, "0x6B175474E89094C44Da98b954EedeAC495271d0F")).toBe(false)
    expect(peerBuysToken(11155111, PEER_USDC)).toBe(false)
  })
})

describe("peerBuyUrl", () => {
  it("fills Peer's buy page with USDC on Ethereum to the address", () => {
    const url = new URL(peerBuyUrl({ recipient: SIPA, returnUrl: "https://app.zk.money" }))
    expect(url.origin + url.pathname).toBe("https://app.peer.xyz/buy")
    expect(Object.fromEntries(url.searchParams)).toEqual({
      referrer: "zk.money",
      referrerLogo: "https://app.zk.money/favicon.png",
      toToken: `1:${PEER_USDC}`,
      recipientAddress: SIPA,
      callbackUrl: "https://app.zk.money",
    })
  })

  it("picks the payment app, with its currency when Peer takes only one", () => {
    const params = (id: string) =>
      new URL(
        peerBuyUrl({
          recipient: SIPA,
          returnUrl: "https://app.zk.money",
          method: PEER_METHODS.find((m) => m.id === id),
        }),
      ).searchParams
    expect(params("venmo").get("paymentPlatform")).toBe("venmo")
    expect(params("venmo").get("inputCurrency")).toBe("USD")
    expect(params("monzo").get("inputCurrency")).toBe("GBP")
    expect(params("revolut").get("paymentPlatform")).toBe("revolut")
    expect(params("revolut").has("inputCurrency")).toBe(false)
  })
})

describe("PEER_METHODS", () => {
  it("marks only the chargeback apps as needing a stake", () => {
    expect(PEER_METHODS.filter((m) => m.stake).map((m) => m.id)).toEqual(["venmo", "paypal"])
  })
})
