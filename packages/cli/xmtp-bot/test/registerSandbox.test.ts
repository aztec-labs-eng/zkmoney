import { describe, expect, it } from "vitest"

import { sandboxRegistrationAddresses } from "../src/commands/registerSandbox.js"

const TUPLE = {
  registry: "0xee17cff830cd8344d3908c2e07f1a57d9605efb6",
  ensDomain: "zk.money",
  rollupVersion: "123",
  entryPoint: "0x00000000000000000000000000000000000000e7",
  accountFactory: "0x345e6f6b7a07f3010a2c7056c8bf4e412ca2dfec",
}

describe("sandboxRegistrationAddresses", () => {
  it("returns the manifest addresses when all are usable", () => {
    expect(sandboxRegistrationAddresses(TUPLE)).toEqual({
      registry: TUPLE.registry,
      factory: TUPLE.accountFactory,
      entryPoint: TUPLE.entryPoint,
      ensDomain: TUPLE.ensDomain,
    })
  })

  it("rejects a zero accountFactory — truthy, but predicts a wrong account", () => {
    expect(() =>
      sandboxRegistrationAddresses({ ...TUPLE, accountFactory: `0x${"0".repeat(40)}` }),
    ).toThrow(/accountFactory/)
  })

  it("rejects an absent or malformed accountFactory", () => {
    expect(() => sandboxRegistrationAddresses({ ...TUPLE, accountFactory: undefined })).toThrow(
      /accountFactory/,
    )
    expect(() => sandboxRegistrationAddresses({ ...TUPLE, accountFactory: "0x1234" })).toThrow(
      /accountFactory/,
    )
  })
})
