import { createHash } from "node:crypto"
import { beforeAll, describe, expect, it } from "vitest"

import { verifyAssertion, verifyAttestation } from "../../src/appAttest/appAttest.js"
import {
  TEST_APP_ID,
  generateAssertion,
  generateAttestation,
  getTestRootCaPem,
} from "./fixtures/generateAttestFixture.js"

const sha256 = (s: string) => createHash("sha256").update(s).digest()
const challenge = sha256("attest-challenge")

// Production only, chained to the fixture root.
const opts = { appId: TEST_APP_ID, acceptDevelopment: false, rootCaPem: "" }
beforeAll(async () => {
  opts.rootCaPem = await getTestRootCaPem()
})

describe("verifyAttestation", () => {
  it("refuses a chain that does not end at Apple's App Attest root", async () => {
    const { attestation, keyId } = await generateAttestation(challenge)
    expect(() =>
      verifyAttestation(attestation, keyId, challenge, {
        appId: TEST_APP_ID,
        acceptDevelopment: false,
      }),
    ).toThrow(/Apple Root CA/)
  })

  it.each([
    ["another app ID", { appId: "TEAM.other.app" }, challenge, /rpIdHash/],
    ["a nonce that does not match the challenge", {}, sha256("other"), /nonce/],
    [
      "a development attestation under production only",
      { development: true },
      challenge,
      /environment/,
    ],
  ])("refuses %s", async (_, fixture, clientDataHash, error) => {
    const { attestation, keyId } = await generateAttestation(challenge, fixture)
    expect(() => verifyAttestation(attestation, keyId, clientDataHash, opts)).toThrow(error)
  })
})

describe("verifyAssertion", () => {
  it("binds the client data hash and returns the assertion's counter", async () => {
    const { attestation, keyId } = await generateAttestation(challenge)
    const { publicKey } = verifyAttestation(attestation, keyId, challenge, opts)
    const signed = sha256("op-a")
    const assertion = await generateAssertion(signed, 7)

    expect(verifyAssertion(assertion, publicKey, signed, opts)).toBe(7)
    expect(() => verifyAssertion(assertion, publicKey, sha256("op-b"), opts)).toThrow(/signature/)
  })
  it("accepts a high-s signature", async () => {
    const { attestation, keyId } = await generateAttestation(challenge)
    const { publicKey } = verifyAttestation(attestation, keyId, challenge, opts)
    const signed = sha256("op-a")
    const assertion = await generateAssertion(signed, 5, true)

    expect(verifyAssertion(assertion, publicKey, signed, opts)).toBe(5)
  })
})
