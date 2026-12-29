// @vitest-environment node
// Splitting a bill as its requester: the ways to get paid, as the app reads them from the page's Stores.
import { WalletError } from "@obsidion/core/errors"
import type { PayDetails } from "@obsidion/front-core/headless"
import { describe, expect, it } from "vitest"
import {
  bankFormats,
  payWayChoices,
  payWaysOf,
  payWaysPublishing,
  removePayWay,
  savePayWay,
  type SavePayDetails,
} from "../src/app/payWays"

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
    await expect(savePayWay(save, cash, 1)).rejects.toThrow(WalletError)
    await expect(savePayWay(save, { kind: "app", app: "nope", handle: "x" })).rejects.toThrow(
      WalletError,
    )
  })

  it("projects pay ways, default country first, and publishing state from local or sent operations", () => {
    const choices = payWayChoices(["en-GB"])
    expect(choices.defaultCountry).toBe("GB")
    expect(choices.countries[0]?.code).toBe("GB")
    const record = {
      id: "current" as const,
      version: 1,
      lastId: 1,
      methods: [{ id: 1, kind: "app" as const, app: "paypal" as const, handle: "a@example.com" }],
      operationId: "op-1",
    }
    const op = (state: "local" | "sent" | "settled" | "failed") =>
      [{ operationId: "op-1", state }] as never
    expect(payWaysPublishing({ records: [record] }, op("local"))).toBe(true)
    expect(payWaysPublishing({ records: [record] }, op("sent"))).toBe(true)
    expect(payWaysPublishing({ records: [record] }, op("settled"))).toBe(false)
    expect(payWaysPublishing({ records: [record] }, op("failed"))).toBe(false)
    expect(payWaysOf({ records: [record], loaded: true }, true, choices)).toMatchObject({
      loaded: true,
      publishing: true,
      full: false,
      ways: [{ id: 1, kind: "app" }],
    })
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
