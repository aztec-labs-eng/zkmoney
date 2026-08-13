import { describe, expect, it } from "vitest"
import { parseFacts } from "../src/releaseCli.ts"

describe("parseFacts", () => {
  it("parses repeated key=value pairs", () => {
    expect(
      parseFacts([
        "services/account-service/url=https://account.staging.zk.money",
        "services/zkmoney-api/url=https://zkmoney.staging.zk.money",
      ]),
    ).toEqual({
      "services/account-service/url": "https://account.staging.zk.money",
      "services/zkmoney-api/url": "https://zkmoney.staging.zk.money",
    })
  })

  it("splits on the first separator only", () => {
    expect(parseFacts(["k=a=b"])).toEqual({ k: "a=b" })
  })

  it("refuses a pair it cannot store", () => {
    expect(() => parseFacts(["novalue"])).toThrow(/<key>=<value>/)
    expect(() => parseFacts(["=orphan"])).toThrow(/<key>=<value>/)
    expect(() => parseFacts(["k="])).toThrow(/non-empty/)
  })
})
