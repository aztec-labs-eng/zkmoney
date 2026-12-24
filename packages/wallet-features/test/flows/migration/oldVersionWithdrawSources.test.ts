import { describe, expect, it, vi } from "vitest"
import {
  holdWithdrawableSources,
  setSourceRefundable,
  setWithdrawableSources,
  withdrawableSourceFor,
  withdrawableSources,
} from "../../../src/flows/migration/oldVersionWithdraw"
const source = (portal: string) => ({ source: { portal }, savings: false, open: vi.fn() } as never)

describe("withdrawable sources", () => {
  it("leaves out an unrefundable portal, and only it, until a refund takes its funds", () => {
    const sources = [source("0xA"), source("0xB")]
    setWithdrawableSources(sources)
    setSourceRefundable("0xa", false)
    const shown = () => withdrawableSources.get().map((s) => s.source.portal)
    expect(shown()).toEqual(["0xB"])
    // A refund already asked for is still found by its portal.
    expect(withdrawableSourceFor("0xa")).toBe(sources[0])

    setWithdrawableSources([...sources])
    expect(shown()).toEqual(["0xB"])

    setSourceRefundable("0xA", true)
    expect(shown()).toEqual(["0xA", "0xB"])
  })

  it("keeps the offer while it is held, then takes what came meanwhile", () => {
    const sources = [source("0xA"), source("0xB"), source("0xC")]
    const shown = () => withdrawableSources.get().map((s) => s.source.portal)
    setWithdrawableSources(sources)
    const release = holdWithdrawableSources()
    setSourceRefundable("0xA", false)
    setWithdrawableSources([sources[0]!, sources[2]!])
    expect(shown()).toEqual(["0xA", "0xB", "0xC"])

    release()
    expect(shown()).toEqual(["0xC"])
  })
})
