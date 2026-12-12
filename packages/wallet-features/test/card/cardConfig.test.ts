import { describe, expect, it } from "vitest"
import { parseCardConfig } from "../../src/card/cardConfig"

const valid = {
  cardApiUrl: "http://127.0.0.1:23102/",
  vaultApiUrl: "http://127.0.0.1:23103",
  system: { batcher: "0x01", signerRegistry: "0x02", cosignerRegistry: "0x03", maxNote: "1000000" },
  senders: ["0xabc"],
  signerImages: ["0x1234"],
  defaultCaps: { perTx: "500", perDay: "2000" },
  managerKey: "ab".repeat(32),
}

describe("parseCardConfig", () => {
  it("has no card section when the text is unset", () => {
    expect(parseCardConfig(undefined)).toEqual({ ok: false, reason: "unset" })
    expect(parseCardConfig("  ")).toEqual({ ok: false, reason: "unset" })
  })

  it("parses a complete config and trims the URLs' trailing slash", () => {
    const parsed = parseCardConfig(JSON.stringify(valid))
    expect(parsed.ok).toBe(true)
    if (parsed.ok) {
      expect(parsed.config.cardApiUrl).toBe("http://127.0.0.1:23102")
      expect(parsed.config.signerImages).toEqual(["0x1234"])
    }
  })

  it("takes the Manager key from the API when the config has none", () => {
    const { managerKey: _unused, ...withoutKey } = valid
    expect(parseCardConfig(JSON.stringify(withoutKey)).ok).toBe(true)
  })

  it.each([
    ["not JSON", "{"],
    ["a bad URL", JSON.stringify({ ...valid, cardApiUrl: "card" })],
    ["a bad address", JSON.stringify({ ...valid, system: { ...valid.system, batcher: "x" } })],
    ["a bad Manager key", JSON.stringify({ ...valid, managerKey: "abcd" })],
    ["five images", JSON.stringify({ ...valid, signerImages: ["1", "2", "3", "4", "5"] })],
    ["a non-numeric cap", JSON.stringify({ ...valid, defaultCaps: { perTx: "1.5", perDay: "2" } })],
  ])("refuses %s", (_, text) => {
    expect(parseCardConfig(text).ok).toBe(false)
  })
})
