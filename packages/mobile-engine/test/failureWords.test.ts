import { readdirSync, readFileSync } from "node:fs"
import { join } from "node:path"
import { errorWords, withdrawalFailureText } from "@obsidion/front-core"
import { describe, expect, it } from "vitest"
import { keptFailure } from "../src/app/failure"

const SRC = join(import.meta.dirname, "../src")
const raises = readdirSync(SRC, { recursive: true, encoding: "utf8" })
  .filter((file) => file.endsWith(".ts"))
  .flatMap((file) => [
    ...readFileSync(join(SRC, file), "utf8").matchAll(/new WalletError\(\s*(?:"([\w.]+)")?/g),
  ])
  .map(([, code]) => code)
/** Each code the page's own code raises, and `unknown`, which a failure that is no `WalletError` takes. */
const codes = [...new Set([...raises, "unknown"])]

describe("the page's failure words", () => {
  it("reads each code the page raises from its source", () => {
    expect(raises.length).toBeGreaterThan(0)
    expect(codes).not.toContain(undefined)
  })

  it.each(codes)("come from the error catalog for %s", (code) => {
    expect(errorWords).toHaveProperty([code!])
  })

  it("word a kept failure by the catalog, and a withdrawal's as the web wallet words it", () => {
    const failed = { code: "tx.failed" } as const
    expect(keptFailure(failed)).toEqual({ ...failed, message: errorWords["tx.failed"] })
    expect(keptFailure(failed, {})).toEqual({
      ...failed,
      message: withdrawalFailureText({ failure: failed }),
    })
    expect(withdrawalFailureText({ failure: failed })).not.toBe(errorWords["tx.failed"])
  })
})
