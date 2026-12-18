import { describe, expect, it } from "vitest"
import { mailingListLink } from "../src/mailingList"

describe("mailingListLink", () => {
  it("tags the list's URL with the wallet and the placement", () => {
    expect(mailingListLink("https://list.example.com/join", "investments")).toBe(
      "https://list.example.com/join?utm_source=wallet&utm_medium=app&utm_campaign=investments",
    )
  })

  it("keeps the list's own query and replaces any UTM tags it had", () => {
    expect(
      mailingListLink("https://list.example.com/join?list=7&utm_source=x", "investments"),
    ).toBe(
      "https://list.example.com/join?list=7&utm_source=wallet&utm_medium=app&utm_campaign=investments",
    )
  })

  it("is undefined without an https URL", () => {
    for (const url of [
      undefined,
      "",
      "not a url",
      "http://list.example.com",
      "javascript:alert(1)",
    ])
      expect(mailingListLink(url, "investments")).toBeUndefined()
  })
})
