import { describe, expect, it } from "vitest"
import { Fr } from "@aztec-labs/aztec.js/fields"
import { payDetailsLinkKey } from "../../src/index.js"

const hex = (bytes: Uint8Array) => Buffer.from(bytes).toString("hex")

describe("payDetailsLinkKey", () => {
  // A changed derivation strands every record already published: no wallet finds it again.
  it("derives the seed every published record is under", () => {
    expect(hex(payDetailsLinkKey(new Fr(0x1234n)).seed)).toBe("dd7146bc571b0477ab838de80253c835")
  })

  it("gives each master secret its own seed", () => {
    expect(hex(payDetailsLinkKey(new Fr(0x1235n)).seed)).not.toBe(
      hex(payDetailsLinkKey(new Fr(0x1234n)).seed),
    )
  })
})
