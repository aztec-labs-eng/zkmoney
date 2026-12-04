/** Which account a route shows and which the switcher lists. */
import { describe, expect, it } from "vitest"
import { selectAccount, selectAccounts } from "../../src/verified/walletAccount"

const BOTH = { savings: true, verified: true }
const NEITHER = { savings: false, verified: false }

describe("selectAccounts", () => {
  it.each([
    ["lists Main alone where nothing else is offered", NEITHER, ["main"]],
    ["lists Savings beside Main", { savings: true, verified: false }, ["main", "savings"]],
    [
      "lists the Verified account beside Main",
      { savings: false, verified: true },
      ["main", "verified"],
    ],
    ["lists Main, Savings, then the Verified account", BOTH, ["main", "savings", "verified"]],
  ])("%s", (_, offered, accounts) => {
    expect(selectAccounts(offered)).toEqual(accounts)
  })
})

describe("selectAccount", () => {
  it.each([
    ["/", BOTH, "main"],
    ["/savings", BOTH, "savings"],
    ["/verified", BOTH, "verified"],
    ["/verified", { savings: true, verified: false }, "main"],
    ["/savings", { savings: false, verified: true }, "main"],
    ["/verified", NEITHER, "main"],
    ["/deposit", BOTH, "main"],
  ])("%s with %j shows %s", (pathname, offered, account) => {
    expect(selectAccount(pathname, offered)).toBe(account)
  })
})
