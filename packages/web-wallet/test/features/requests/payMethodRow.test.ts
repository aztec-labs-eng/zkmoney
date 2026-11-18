import { describe, expect, it } from "vitest"
import type { PayMethod } from "@obsidion/front-core"
import { payMethodRow } from "../../../src/features/requests/PayDirectly/payMethodRow"

describe("payMethodRow", () => {
  it.each<[string, PayMethod, string | undefined]>([
    ["a Revolut handle", { id: 1, kind: "revolut", handle: "@ada" }, "https://revolut.me/ada"],
    ["a Venmo handle", { id: 1, kind: "venmo", handle: "ada-l" }, "https://venmo.com/u/ada-l"],
    [
      "a paypal.me link",
      { id: 1, kind: "paypal", handle: "https://www.paypal.me/ada" },
      "https://paypal.me/ada",
    ],
    ["a PayPal email", { id: 1, kind: "paypal", handle: "ada@example.com" }, undefined],
    [
      "a handle that tries to leave the app's page",
      { id: 1, kind: "revolut", handle: "../x?y#z" },
      "https://revolut.me/..%2Fx%3Fy%23z",
    ],
  ])("opens %s on the app's own page", (_, method, href) => {
    expect(payMethodRow(method).href).toBe(href)
  })

  it("copies an IBAN without the spaces it shows in groups of four", () => {
    const row = payMethodRow({ id: 2, kind: "iban", name: "Ada", iban: "DE89 370400440532013000" })
    expect(row).toMatchObject({
      account: "DE89 3704 0044 0532 0130 00",
      value: "DE89370400440532013000",
    })
    expect(row.href).toBeUndefined()
  })
})
