import { describe, expect, it } from "vitest"
import { avatarColors } from "@obsidion/web-ds"

/** Parity pin: web-ds `avatarColors` against mobile's `avatarColorsForTag` goldens
 *  (packages/mobile/wallet-mobile/src/utils/avatarColors.ts) — same tag, same gradient. */
describe("avatar gradient parity", () => {
  const MOBILE_GOLDEN: Record<string, readonly [string, string]> = {
    alice: ["#A000FF", "#FE708B"],
    bob: ["#56E79D", "#0099FF"],
    cyphergirl: ["#9907FF", "#2E6DFE"],
    satoshi: ["#FF7A00", "#FE708B"],
  }

  it("web-ds avatarColors matches mobile's fixtures", () => {
    for (const [tag, expected] of Object.entries(MOBILE_GOLDEN)) {
      expect(avatarColors(tag)).toEqual(expected)
    }
  })

  it("is case-insensitive like mobile", () => {
    expect(avatarColors("Alice")).toEqual(avatarColors("alice"))
  })
})
