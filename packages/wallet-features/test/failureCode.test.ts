import { WalletError } from "@obsidion/core/errors"
import { describe, expect, it } from "vitest"
import { failureCode } from "../src/failureCode"

describe("failureCode", () => {
  // The dangerous shapes: a tag may contain hyphens, and the verification errors carry a bare wire
  // name beside the account address with no @ anywhere. Both must reduce to a label.
  it("labels a hyphenated tag without echoing the tag", () => {
    const taken = new WalletError("name.registered", undefined, { data: { handle: "alice-bob" } })
    expect(failureCode(taken)).toBe("tag_taken")
  })

  it("degrades an unrecognised message to unknown rather than passing it through", () => {
    expect(failureCode(new Error("@alice-bob.zk.money exploded at 0xbeef"))).toBe("unknown")
  })

  it("accepts non-Error throws", () => {
    expect(failureCode("wallet not ready")).toBe("wallet_not_ready")
  })

  it("names a tag the Resolver holds no wallet for by its code", () => {
    const err = new WalletError("contact.unregistered", "@alice", { data: { tag: "alice" } })
    expect(failureCode(err)).toBe("user_not_registered")
  })

  it("names a locked wallet by its code", () => {
    expect(failureCode(new WalletError("account.locked", "no session keys"))).toBe("wallet_locked")
  })

  it("names a tag the passkey did not claim by its code", () => {
    const err = new WalletError("onboarding.tagMismatch", undefined, { data: { handle: "bob" } })
    expect(failureCode(err)).toBe("tag_mismatch")
  })

  it("maps a backup passkey whose envelope did not open by the error's name", () => {
    const err = new Error("passkey envelope: decrypt")
    err.name = "PasskeyEnvelopeError"
    expect(failureCode(err)).toBe("backup_envelope_failed")
  })

  it("gives a creation the browser mislabelled and left incomplete its own code", () => {
    // Its own bucket, so the Safari cohort is not folded into the provider refusals.
    const err = new Error("This browser didn't return everything the wallet needs from your phone.")
    err.name = "IncompleteCreationError"
    expect(failureCode(err)).toBe("passkey_incomplete_creation")
  })

  it("has no code for a browser that can't run passkeys, whichever way it says so", () => {
    // Android web views and iOS app browsers; their refusal card must not change these codes.
    const unsupported = new DOMException(
      "Error connecting to Web Authentication service",
      "NotSupportedError",
    )
    const closed = new DOMException(
      "The operation either timed out or was not allowed. See: https://www.w3.org/TR/webauthn-2/#sctn-privacy-considerations-client.",
      "NotAllowedError",
    )
    expect(failureCode(unsupported)).toBe("unknown")
    expect(failureCode(closed)).toBe("unknown")
  })
})
