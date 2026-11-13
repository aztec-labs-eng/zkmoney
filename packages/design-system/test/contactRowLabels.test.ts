import { describe, expect, it } from "vitest"
import { contactRowLabels } from "../src/components/Rows"

describe("contactRowLabels", () => {
  it.each([
    [{ tag: "alex" }, { title: "@alex", subtitle: "zk.money", initialSource: "alex" }],
    [
      { tag: "alex", name: "Alex Smith" },
      { title: "Alex Smith", subtitle: "@alex.zk.money", initialSource: "Alex Smith" },
    ],
    [
      { tag: "alex", name: "0xabc123" },
      { title: "@alex", subtitle: "zk.money", initialSource: "alex" },
    ],
    [
      { tag: "0x5c1A…7e02", name: "Rainbow", isL1: true },
      { title: "Rainbow", subtitle: "0x5c1A…7e02", initialSource: "Rainbow" },
    ],
    [
      { tag: "0x5c1A…7e02", name: "External Wallet", isL1: true },
      { title: "Ethereum wallet", subtitle: "0x5c1A…7e02", initialSource: "0x5c1A…7e02" },
    ],
  ])("names %o", (input, expected) => {
    expect(contactRowLabels(input)).toMatchObject(expected)
  })
})
