import { WalletError, type ErrorCode } from "@obsidion/core/errors"
import { describe, expect, it } from "vitest"
import { errorCatalog, errorCopy, type Choice, type ErrorEntry } from "../src/errorCatalog"
import copy from "../src/errorCatalog.copy"

const codes = Object.keys(errorCatalog) as ErrorCode[]

const slotsIn = (text: string) => [...text.matchAll(/\{(\w+)\}/g)].map(([, name]) => name!)

describe("errorCopy", () => {
  it.each(codes)("fills each slot %s's words name from the error's data", (code) => {
    const entry: ErrorEntry = errorCatalog[code]
    const pieces = entry.words === undefined ? [] : [entry.words].flat()
    const choices = pieces.filter((piece): piece is Choice => typeof piece !== "string")
    // Each case of each choice once, the other choices on their defaults.
    const picks: Record<string, string>[] = [
      {},
      ...choices.flatMap((choice) =>
        Object.keys(choice.cases).map((key) => ({ [choice.by]: key })),
      ),
    ]
    for (const pick of picks) {
      const chosen = pieces.map((piece) =>
        typeof piece === "string" ? piece : piece.cases[pick[piece.by] ?? ""] ?? piece.else,
      )
      const slots = chosen.flatMap(slotsIn)
      const data = { ...pick, ...Object.fromEntries(slots.map((name) => [name, `<${name}>`])) }
      const text = errorCopy(new WalletError(code, undefined, { data }))
      expect(text === undefined).toBe(entry.words === undefined)
      expect(text ?? "").not.toMatch(/\{\w+\}/)
      for (const name of slots) expect(text).toContain(`<${name}>`)
    }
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
