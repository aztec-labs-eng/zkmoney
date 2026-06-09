import { describe, it, expect } from "vitest"
import { parseSubdomainTag } from "../subdomain"

const DEV = "dev.zk.money"
const APEX = "zk.money"

describe("parseSubdomainTag", () => {
  it("extracts the label on the dev tier", () => {
    expect(parseSubdomainTag("alice.dev.zk.money", DEV)).toBe("alice")
  })

  it("extracts the label on the apex", () => {
    expect(parseSubdomainTag("alice.zk.money", APEX)).toBe("alice")
  })

  it("lowercases the host", () => {
    expect(parseSubdomainTag("ALICE.dev.zk.money", DEV)).toBe("alice")
  })

  it("tolerates a trailing FQDN dot", () => {
    expect(parseSubdomainTag("alice.dev.zk.money.", DEV)).toBe("alice")
  })

  it("returns null for the bare apex (no name)", () => {
    expect(parseSubdomainTag("dev.zk.money", DEV)).toBeNull()
    expect(parseSubdomainTag("zk.money", APEX)).toBeNull()
  })

  it("returns null for a foreign host", () => {
    expect(parseSubdomainTag("alice.evil.com", DEV)).toBeNull()
    expect(parseSubdomainTag("zk.money.evil.com", APEX)).toBeNull()
  })

  it("returns null when more than one label remains", () => {
    // `foo.bar` is not a single label.
    expect(parseSubdomainTag("foo.bar.dev.zk.money", DEV)).toBeNull()
    // Wrong base domain leaves a dotted remainder.
    expect(parseSubdomainTag("alice.dev.zk.money", APEX)).toBeNull()
  })

  it("only reads the host, so a /connect path is irrelevant (hostname has no path)", () => {
    // window.location.hostname never includes the path/fragment; this documents
    // that the parser operates on the host alone (plan R5).
    expect(parseSubdomainTag("alice.dev.zk.money", DEV)).toBe("alice")
  })
})
