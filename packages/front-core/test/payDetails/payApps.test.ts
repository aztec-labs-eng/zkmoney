import { describe, expect, it } from "vitest"
import { payAppLink } from "../../src/core/payDetails/payApps"

describe("an app's pay page", () => {
  it("opens for a tag, with its @ or $ dropped", () => {
    expect(payAppLink("revolut", "@joeandrews")).toBe("https://revolut.me/joeandrews")
    expect(payAppLink("cashapp", "$joe")).toBe("https://cash.app/$joe")
  })

  it("does not open for an email or a phone number", () => {
    expect(payAppLink("wise", "joe@example.com")).toBeUndefined()
    expect(payAppLink("venmo", "+1 (555) 010-2030")).toBeUndefined()
  })

  it("opens PayPal only for a PayPal.Me link", () => {
    expect(payAppLink("paypal", "paypal.me/JoeAndrews")).toBe("https://paypal.me/JoeAndrews")
    expect(payAppLink("paypal", "joeandrews")).toBeUndefined()
  })

  it("has no page for an app without one", () => {
    expect(payAppLink("pix", "joe@example.com")).toBeUndefined()
  })
})
