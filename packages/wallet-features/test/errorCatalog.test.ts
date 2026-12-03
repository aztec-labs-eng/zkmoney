import { WalletError, type ErrorCode } from "@obsidion/core/errors"
import { describe, expect, it } from "vitest"
import { errorCatalog, errorCopy, type ErrorEntry } from "../src/errorCatalog"
import copy from "../src/errorCatalog.copy"

const codes = Object.keys(errorCatalog) as ErrorCode[]

describe("errorCopy", () => {
  it.each(codes)("fills each slot %s's words name from the error's data", (code) => {
    const entry: ErrorEntry = errorCatalog[code]
    const slots = [...(entry.words ?? "").matchAll(/\{(\w+)\}/g)].map(([, name]) => name!)
    const data = Object.fromEntries(slots.map((name) => [name, `<${name}>`]))
    const text = errorCopy(new WalletError(code, undefined, { data }))
    expect(text === undefined).toBe(entry.words === undefined)
    expect(text ?? "").not.toMatch(/\{\w+\}/)
    for (const name of slots) expect(text).toContain(`<${name}>`)
  })

  it("has no words for an error without a code", () => {
    expect(errorCopy(new Error("raw text"))).toBeUndefined()
  })
})

describe("errorCatalog", () => {
  it("shows each code the words its copy file keys by that code", () => {
    for (const [code, words] of Object.entries(copy))
      expect(errorCatalog).toHaveProperty([code, "words"], words)
  })
})
