/** The cardProgram feature's payload. */
import { describe, expect, it } from "vitest"
import { parseFeaturesDocument } from "../../src/index.js"

const address = (n: number) => `0x${n.toString(16).padStart(64, "0")}`
const payload = () => ({
  cardApiUrl: "https://card.mock.example",
  registry: address(1),
  settlementAccount: address(2),
  operatorAccount: address(3),
  rateCap: "5000000000000000000000",
  userChangeDelay: 3600,
  exitDelay: 86400,
  perTxnCap: "500000000000000000000",
  perDayCap: "1000000000000000000000",
})
const read = (cardProgram: unknown) =>
  parseFeaturesDocument({
    schemaVersion: "1",
    profileId: "mock-v1",
    network: "testnet",
    features: { cardProgram },
  })

describe("the cardProgram feature", () => {
  it("reads the Vault program and the Card System URL", () => {
    const { cardProgram } = read(payload()).features
    expect(cardProgram?.cardApiUrl).toBe("https://card.mock.example")
    expect(cardProgram?.exitDelay).toBe(86400)
  })

  it("reads the earlier program versions in order", () => {
    const old = {
      registry: address(7),
      settlementAccount: address(8),
      rateCap: "1",
      userChangeDelay: 60,
      exitDelay: 120,
      perTxnCap: "2",
      perDayCap: "3",
    }
    const { cardProgram } = read({ ...payload(), previous: [old, { ...old, rateCap: "9" }] }).features
    expect(cardProgram?.previous?.map((v) => v.rateCap)).toEqual(["1", "9"])
  })

  it("refuses a payload with a malformed address", () => {
    expect(() => read({ ...payload(), registry: "0x12" })).toThrow(/registry/)
  })

  it("refuses an amount that is not whole base units", () => {
    expect(() => read({ ...payload(), rateCap: "1.5" })).toThrow(/rateCap/)
  })
})
