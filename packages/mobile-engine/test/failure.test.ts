import { errorWords, withdrawalFailureText } from "@obsidion/front-core"
import { describe, expect, it } from "vitest"
import { keptFailure } from "../src/app/failure"

describe("a kept failure's words", () => {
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
