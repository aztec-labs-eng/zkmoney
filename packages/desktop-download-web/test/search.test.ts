import { describe, expect, it } from "vitest"
import { searchDocs } from "../src/search"

describe("searchDocs", () => {
  it("says nothing until the query is worth running", () => {
    expect(searchDocs("")).toEqual([])
    expect(searchDocs("a")).toEqual([])
  })

  it("finds a page by its own name first", () => {
    expect(searchDocs("glossary")[0].label).toBe("Glossary")
  })

  it("finds a word in the body and quotes it back", () => {
    const hits = searchDocs("passkey")
    expect(hits.length).toBeGreaterThan(0)
    expect(hits.every((hit) => hit.snippet.toLowerCase().includes("passkey"))).toBe(true)
  })

  it("leaves the legal pages out", () => {
    expect(searchDocs("arbitration")).toEqual([])
    expect(searchDocs("terms of use").some((hit) => hit.path === "/terms")).toBe(false)
  })

  it("strips markdown out of a snippet", () => {
    for (const hit of searchDocs("withdrawal")) {
      expect(hit.snippet).not.toMatch(/[#*`]|\]\(/)
    }
  })
})
