import { describe, expect, it } from "vitest"
import { tagUnpicked } from "../../src/onboarding/tagUnpicked"

const identity = { address: "0xabc" }

describe("tagUnpicked", () => {
  it("holds only for a drawn tag on a device where no passkey opened a wallet", () => {
    const cases: [string | undefined, object | null | undefined][] = [
      ["brave-otter-42", null],
      ["brave-otter-42", identity],
      ["brave-otter-42", undefined],
      [undefined, null],
    ]
    expect(cases.map(([draft, entered]) => tagUnpicked(draft, entered))).toEqual([
      true,
      false,
      false,
      false,
    ])
  })
})
