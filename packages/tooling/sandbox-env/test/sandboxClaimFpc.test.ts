import { describe, expect, it } from "vitest"
import { assertFeeSplitterPays } from "../scripts/lib/sandboxClaimFpc.js"

const FPC = `0x${"0a".repeat(32)}`
const EARLIER = `0x${"0b".repeat(32)}`
const FEE_SPLITTER = `0x${"01".repeat(20)}`

/** An L1 whose FeeSplitter pays `fpc`. */
const l1 = (fpc: string) => ({ readContract: async () => fpc } as never)

describe("the FeeSplitter a sandbox reuses", () => {
  it("is taken when it pays its ClaimFPC", async () => {
    await expect(assertFeeSplitterPays(l1(FPC), FPC, FEE_SPLITTER)).resolves.toBeUndefined()
  })

  it("is refused when it pays an earlier one", async () => {
    await expect(assertFeeSplitterPays(l1(EARLIER), FPC, FEE_SPLITTER)).rejects.toThrow(
      `the supplied FeeSplitter pays ${EARLIER}`,
    )
  })
})
