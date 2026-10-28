import { describe, expect, it } from "vitest"
import { searchDocs } from "../src/docs/search"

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

describe("a query of several words", () => {
  it("wants every word, in any order", () => {
    const forward = searchDocs("deposit fee").map((hit) => hit.label)
    const backward = searchDocs("fee deposit").map((hit) => hit.label)
    expect(forward).toEqual(backward)
    expect(forward.length).toBeGreaterThan(0)
  })

  it("leaves out a page that carries only one of the words", () => {
    expect(searchDocs("passkey arbitration")).toEqual([])
  })

  it("keeps a snippet inside a sidebar", () => {
    for (const hit of searchDocs("sanction")) {
      for (const token of hit.snippet.split(" ")) {
        expect(token.length).toBeLessThanOrEqual(33)
      }
    }
  })

  it("does not swallow the underscores in an environment variable", () => {
    const hit = searchDocs("OXIDE_RELAYER_SDN_URL")[0]
    expect(hit?.snippet).toContain("OXIDE_RELAYER_SDN_URL")
  })
})

describe("a page answers only for what its result can show", () => {
  it("does not match a word that appears only in a link's URL", () => {
    // Every page that links /docs/glossary#… used to answer "glossary" with an unrelated snippet.
    const labels = searchDocs("glossary").map((hit) => hit.label)
    expect(labels).toEqual(["Glossary", "Overview"])
  })

  it("does not match a heading's link target", () => {
    expect(searchDocs("leftover-passkey")).toEqual([])
  })

  it("finds a command inside a code block, and quotes it", () => {
    const hit = searchDocs("describe-eif")[0]
    expect(hit.label).toBe("How to run an enclave")
    expect(hit.snippet).toContain("describe-eif")
  })

  it("quotes the query back in every result", () => {
    for (const query of ["passkey", "relayer", "withdrawal"]) {
      for (const hit of searchDocs(query)) {
        const shown = `${hit.label} ${hit.snippet}`.toLowerCase()
        expect(shown, `${query} → ${hit.label}`).toContain(query)
      }
    }
  })
})
