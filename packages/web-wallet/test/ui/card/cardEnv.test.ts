// @vitest-environment node
import { describe, expect, it } from "vitest"
import { isCardConfigured, readCardEnv } from "../../../src/ui/card/cardEnv"

const PROGRAM = JSON.stringify({
  token: "0x01",
  registry: "0x02",
  pca: "0x03",
  unitsPerCent: "10000",
  maxTransferUnits: "2583000000000000000000",
})

describe("card env", () => {
  it("is off until the build names a Card API and a program", () => {
    expect(isCardConfigured({})).toBe(false)
    expect(isCardConfigured({ VITE_CARD_API_URL: "http://card.test" })).toBe(false)
    expect(isCardConfigured({ VITE_CARD_PROGRAM: PROGRAM })).toBe(false)
  })

  it("reads the API, the program and the sandbox", () => {
    const env = readCardEnv({
      VITE_CARD_API_URL: "http://card.test/",
      VITE_CARD_SANDBOX_URL: "http://rain.test/",
      VITE_CARD_PROGRAM: PROGRAM,
    })
    expect(env?.apiUrl).toBe("http://card.test")
    expect(env?.sandboxUrl).toBe("http://rain.test")
    expect(env?.program.unitsPerCent).toBe("10000")
  })

  it("has no sandbox unless the build sets one", () => {
    const env = readCardEnv({ VITE_CARD_API_URL: "http://card.test", VITE_CARD_PROGRAM: PROGRAM })
    expect(env?.sandboxUrl).toBeUndefined()
  })

  it("refuses a program that is not JSON or lacks a field", () => {
    expect(readCardEnv({ VITE_CARD_API_URL: "http://c", VITE_CARD_PROGRAM: "{" })).toBeUndefined()
    expect(
      readCardEnv({ VITE_CARD_API_URL: "http://c", VITE_CARD_PROGRAM: '{"token":"0x01"}' }),
    ).toBeUndefined()
  })
})
