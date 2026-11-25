import { describe, expect, it } from "vitest"
import { fmt } from "../src/fmt"

describe("fmt", () => {
  it("fills each placeholder, as often as it appears", () => {
    expect(fmt("{tag}:{amount}:{tag}", { tag: "@ada", amount: 5 })).toBe("@ada:5:@ada")
  })

  it("returns a string with no placeholders unchanged", () => {
    expect(fmt("plain")).toBe("plain")
  })
})
