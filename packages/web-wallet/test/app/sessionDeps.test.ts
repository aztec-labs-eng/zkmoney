import { describe, expect, it } from "vitest"
import { pageSessionDeps } from "../../src/app/sessionDeps"
import { namespaceOf, openSession } from "../../src/session/session"
import { testPage } from "../support/page"

describe("a page's sessions", () => {
  it("share the page's prover, wallet request, registration turn and sponsors", () => {
    const deps = pageSessionDeps(testPage())
    const visitor = openSession(deps(namespaceOf(null)))
    const account = openSession(deps(namespaceOf("account-a")))
    expect(account.page.proving).toBe(visitor.page.proving)
    expect(account.page.walletPrompt).toBe(visitor.page.walletPrompt)
    expect(account.page.registrationTurn).toBe(visitor.page.registrationTurn)
    expect(account.page.sponsors).toBe(visitor.page.sponsors)
    visitor.close()
    account.close()
  })
})
