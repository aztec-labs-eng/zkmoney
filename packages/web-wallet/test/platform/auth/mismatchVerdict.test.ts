// @vitest-environment node
/** The verdict the wallet put on a stored-address mismatch, which picks the screens' card. */
import { judgedMismatch, WalletError } from "@obsidion/front-core"
import { describe, expect, it } from "vitest"
import { mismatchVerdictOf, observedOf } from "../../../src/platform/auth/WebAlphaAuthService"

describe("mismatchVerdictOf", () => {
  it("reads the verdict a mismatch carries", () => {
    const bare = new WalletError("passkey.storedAddressMismatch")
    expect(mismatchVerdictOf(judgedMismatch(bare, "wrong-key", undefined))).toBe("wrong-key")
    expect(mismatchVerdictOf(bare)).toBeUndefined()
  })

  it("reads no verdict off any other error, even one with the data", () => {
    expect(
      mismatchVerdictOf(
        new WalletError("passkey.unasked", undefined, { data: { verdict: "wrong-key" } }),
      ),
    ).toBeUndefined()
    expect(
      mismatchVerdictOf(Object.assign(new Error("x"), { verdict: "wrong-key" })),
    ).toBeUndefined()
    expect(mismatchVerdictOf(undefined)).toBeUndefined()
  })

  it("reads a verdict it does not know as none", () => {
    const odd = new WalletError("passkey.storedAddressMismatch", undefined, {
      data: { verdict: "maybe" },
    })
    expect(mismatchVerdictOf(odd)).toBeUndefined()
  })
})

describe("observedOf", () => {
  it("reads how the passkey behind a mismatch was reached", () => {
    const err = judgedMismatch(new WalletError("passkey.storedAddressMismatch"), "wrong-key", {
      attachment: "platform",
      recordAaguid: "aaguid",
    })
    expect(observedOf(err)).toEqual({ attachment: "platform", recordAaguid: "aaguid" })
    expect(observedOf(new WalletError("passkey.unasked"))).toBeUndefined()
  })
})
