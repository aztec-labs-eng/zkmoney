// @vitest-environment node
// Splitting a bill as its requester: the ways to get paid, as the app reads them from the page's Stores.
import { WalletError } from "@obsidion/core/errors"
import type { PayDetails } from "@obsidion/front-core/headless"
import { describe, expect, it } from "vitest"
import { bankFormats, removePayWay, savePayWay, type SavePayDetails } from "../src/app/payWays"

describe("the ways to get paid", () => {
  /** `savePayDetails` over details kept in memory. */
  function store(): { save: SavePayDetails; details: () => PayDetails | undefined } {
    let details: PayDetails | undefined
    return {
      save: async (change) => {
        const result = change(details)
        if ("details" in result) details = result.details
        return result
      },
      details: () => details,
    }
  }

  it("saves a way under its new id, names what a field lacks, and removes it", async () => {
    const { save, details } = store()
    expect(await savePayWay(save, { kind: "app", app: "paypal", handle: "" })).toEqual({
      problems: { handle: "required" },
    })
    const noCountry = { kind: "bank", country: "", format: "", name: "Ada", fields: {} } as const
    expect(await savePayWay(save, noCountry)).toMatchObject({ problems: { country: "invalid" } })
    expect(await savePayWay(save, { kind: "app", app: "paypal", handle: "a@example.com" })).toEqual(
      { saved: true, id: 1 },
    )
    const cash = { kind: "other", label: "Cash", details: "In person" } as const
    expect(await savePayWay(save, cash, 1)).toEqual({ saved: true, id: 1 })
    expect(details()?.methods).toEqual([{ id: 1, ...cash }])
    await removePayWay(save, 1)
    expect(details()).toEqual({ lastId: 1, methods: [] })
    await expect(savePayWay(save, { kind: "app", app: "nope", handle: "x" })).rejects.toThrow(
      WalletError,
    )
  })

  it("lays out a country's bank formats as the web's form does", () => {
    const formats = bankFormats("GB")
    expect(formats.map((f) => f.id)).toEqual(["gb", "iban"])
    expect(formats[0]?.fields).toMatchObject([
      { key: "sortCode", placeholder: "##-##-##" },
      { key: "account", placeholder: "########" },
    ])
  })
})
