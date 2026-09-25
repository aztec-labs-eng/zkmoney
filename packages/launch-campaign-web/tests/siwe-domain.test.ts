import { describe, expect, it } from "vitest"
import { siweDomain } from "../src/registration/siweMessage"

describe("siweDomain", () => {
  it("names the canonical site so every host serving the build passes the plugin's domain check", () => {
    expect(siweDomain("https://wallet.staging.zk.money", "wallet-pr-12.staging.zk.money")).toBe(
      "wallet.staging.zk.money",
    )
    expect(siweDomain("https://wallet.staging.zk.money/", "x")).toBe("wallet.staging.zk.money")
    expect(siweDomain("http://localhost:3000", "127.0.0.1:3000")).toBe("localhost:3000")
  })

  it("falls back to the page host without a usable configured origin", () => {
    expect(siweDomain(undefined, "localhost:3000")).toBe("localhost:3000")
    expect(siweDomain("", "localhost:3000")).toBe("localhost:3000")
    expect(siweDomain("not a url", "localhost:3000")).toBe("localhost:3000")
  })
})
