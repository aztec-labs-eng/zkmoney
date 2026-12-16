// @vitest-environment node
/** The nav entry lit for a route: the flows Payments lists light it, a contact lights Contacts. */
import { describe, expect, it } from "vitest"
import { activePath } from "../../../src/ui/shell/AppShell/activePath"

describe("activePath", () => {
  it.each([
    ["/", "/"],
    ["/wallet", "/wallet"],
    ["/savings", "/savings"],
    ["/invest", "/invest"],
    ["/pots", "/pots"],
    ["/card", "/card"],
    ["/activity", "/activity"],
    ["/payments", "/payments"],
    ["/deposit", "/payments"],
    ["/send", "/payments"],
    ["/withdraw/fresh", "/payments"],
    ["/links/new", "/payments"],
    ["/contacts", "/contacts"],
    ["/contacts/ada", "/contacts"],
    ["/contacts/ada/send", "/contacts"],
    ["/connect", "/contacts"],
    ["/requests", "/requests"],
    ["/requests/non-contacts", "/requests"],
    ["/receive", "/requests"],
    ["/splits/new", "/requests"],
    ["/splits/2", "/requests"],
    ["/request-links/0x0d", "/requests"],
    ["/pay-ways", "/requests"],
    ["/paylinks", "/wallet"],
    ["/settings", "/settings"],
    ["/unknown", "/"],
  ])("%s lights the %s entry", (pathname, item) => {
    expect(activePath(pathname)).toBe(item)
  })
})
