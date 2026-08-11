import { describe, expect, it } from "vitest"
import { assertJwtEmailMatchesCommitment, EMAIL_LEN, poseidon2HashPackedString } from "./utils.js"
import { Fr } from "@aztec/foundation/curves/bn254"

const EMAIL = "alice@example.com"

function fakeGoogleJwt(email: string): string {
  const b64 = (o: object) => Buffer.from(JSON.stringify(o)).toString("base64url")
  const header = b64({ kid: "kid1", alg: "RS256" })
  const payload = b64({
    aud: "aud",
    sub: "sub",
    iss: "https://accounts.google.com",
    iat: 1,
    email,
    email_verified: true,
  })
  return `${header}.${payload}.sig`
}

describe("assertJwtEmailMatchesCommitment", () => {
  const commitment = new Fr(poseidon2HashPackedString(EMAIL, EMAIL_LEN))

  it("passes when the token email hashes to the commitment", () => {
    expect(() =>
      assertJwtEmailMatchesCommitment(fakeGoogleJwt(EMAIL), "google", commitment),
    ).not.toThrow()
  })

  it("throws for a different email", () => {
    expect(() =>
      assertJwtEmailMatchesCommitment(fakeGoogleJwt("mallory@example.com"), "google", commitment),
    ).toThrow(/locked to a different email.*mallory@example.com/)
  })
})
