import { describe, expect, it, vi } from "vitest"
import {
  setWithdrawableSources,
  skipUnrefundableSource,
  withdrawableSources,
} from "../../../../src/features/migration/oldVersionWithdraw"
const source = (portal: string) => ({ source: { portal }, savings: false, open: vi.fn() } as never)

describe("withdrawable sources", () => {
  it("skips an unrefundable portal, and only it, on a later publish", async () => {
    const sources = [source("0xA"), source("0xB")]
    setWithdrawableSources(sources)
    skipUnrefundableSource({ portal: "0xa" } as never)
    const shown = () => withdrawableSources.get().map((s) => s.source.portal)
    expect(shown()).toEqual(["0xB"])

    setWithdrawableSources(sources)
    expect(shown()).toEqual(["0xB"])
  })
})
