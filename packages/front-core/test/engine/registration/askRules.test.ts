/** A front's build-time asks: its figure for each kind when it parses, core's constant otherwise. */
import { REGISTRATION_ASK_DEPOSIT_TOTAL } from "@obsidion/core/constants"
import { describe, expect, it } from "vitest"
import { frontAskRules, type AskOverride } from "../../../src/engine/registration/askRules"

const setting = (name: string, value: string | undefined): AskOverride => ({
  name,
  read: () => value,
})

describe("frontAskRules", () => {
  it("asks the build's figure for each kind", () => {
    const { askedTotal } = frontAskRules({
      earned_tag: setting("EARNED", "10"),
      standard: setting("STANDARD", "20"),
    })
    expect(askedTotal("earned_tag")).toBe(10n)
    expect(askedTotal("standard")).toBe(20n)
  })

  it.each([
    ["unset", undefined],
    ["empty", ""],
    ["not a number", "ten"],
  ])("asks core's constant when the build's figure is %s", (_, value) => {
    const { askedTotal } = frontAskRules({
      earned_tag: setting("EARNED", value),
      standard: setting("STANDARD", value),
    })
    expect(askedTotal("earned_tag")).toBe(REGISTRATION_ASK_DEPOSIT_TOTAL.earned_tag)
    expect(askedTotal("standard")).toBe(REGISTRATION_ASK_DEPOSIT_TOTAL.standard)
  })

  it("refuses a kind it has no setting for, rather than pricing it as another", () => {
    const { askedTotal } = frontAskRules({
      earned_tag: setting("EARNED", "10"),
      standard: setting("STANDARD", "20"),
    })
    expect(() => askedTotal("future_kind" as never)).toThrow(
      expect.objectContaining({ code: "invariant" }),
    )
  })

  it("reads the figure on every ask, and names each kind's setting", () => {
    let standard: string | undefined = "20"
    const { askedTotal, askRules } = frontAskRules({
      earned_tag: setting("EARNED", undefined),
      standard: { name: "STANDARD", read: () => standard },
    })
    expect(askedTotal("standard")).toBe(20n)
    standard = "30"
    expect(askRules.askedTotal("standard")).toBe(30n)
    expect(askRules.askOverrideName("earned_tag")).toBe("EARNED")
    expect(askRules.askOverrideName("standard")).toBe("STANDARD")
  })
})
