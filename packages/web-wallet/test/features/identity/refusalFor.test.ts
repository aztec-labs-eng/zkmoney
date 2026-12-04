// @vitest-environment node
/** Which passkey refusals offer a retry. */
import { describe, expect, it } from "vitest"
import { refusalFor } from "../../../src/ui/identity/PasskeyRefusal"

describe("refusalFor", () => {
  it("offers no retry where another attempt cannot help", () => {
    expect(refusalFor({ name: "passkey.credentialRotated" }).retry).toBe(false)
    expect(refusalFor({ name: "passkey.ambiguous" }).retry).toBe(false)
    expect(refusalFor({ name: "passkey.phoneRequired" }).retry).toBe(true)
    expect(refusalFor({ name: "error" }).retry).toBe(true)
  })
})
