import { describe, expect, it } from "vitest"
import { DOCS_ORIGIN, DOCS_URL, PRIVACY_POLICY_URL, TERMS_URL } from "../src/links"

/**
 * The docs host serves the documentation under /docs and the legal pages at its top level, and
 * redirects its root to /docs. These links must name those paths directly: a root link costs a
 * redirect, and a legal path under /docs does not exist.
 */
describe("the outbound links", () => {
  const links = { DOCS_URL, TERMS_URL, PRIVACY_POLICY_URL }

  it("all point at the docs origin", () => {
    for (const [name, href] of Object.entries(links)) {
      expect(new URL(href).origin, name).toBe(DOCS_ORIGIN)
    }
  })

  it("name the documentation index, not the redirecting root", () => {
    expect(new URL(DOCS_URL).pathname).toBe("/docs")
  })

  it("keep the legal pages at the top level of the docs host", () => {
    expect(new URL(TERMS_URL).pathname).toBe("/terms")
    expect(new URL(PRIVACY_POLICY_URL).pathname).toBe("/privacy-policy")
  })
})
