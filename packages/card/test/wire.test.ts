import { describe, expect, it } from "vitest"
import { keysToWire } from "../src/wire.js"

describe("wire form", () => {
  it("names the Vault keys as the Card System reads them", () => {
    const k = (v: string) => ({ toString: () => v })
    expect(
      keysToWire({
        masterNullifierHidingSecretKey: k("0x1"),
        masterIncomingViewingSecretKey: k("0x2"),
        masterOutgoingViewingSecretKey: k("0x3"),
        masterTaggingSecretKey: k("0x4"),
        masterMessageSigningPublicKey: k("0x5"),
        masterFallbackPublicKey: k("0x6"),
      }),
    ).toEqual({ nhk: "0x1", ivsk: "0x2", ovsk: "0x3", tsk: "0x4", mspk: "0x5", fbpk: "0x6" })
  })
})
