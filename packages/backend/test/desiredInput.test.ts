import { expect, test } from "vitest"
import { assertDesiredClaimFpcInput, assertDesiredFrontendInput } from "../src/desiredInput.js"

function input() {
  const a = "0x" + "11".repeat(20),
    f = "0x" + "22".repeat(32)
  return {
    operation: "inspect",
    check: "prepare",
    profile: {},
    profileId: "staging-gen-v10",
    versionId: "0.12.0",
    accountSchema: "account_v10",
    profileSha256: "a".repeat(64),
    accountServiceUrl: "https://example.test",
    nodeUrl: "https://example.test",
    l1RpcUrl: "https://example.test",
    registrationOwner: a,
    registryAddress: a,
    rollupAddress: a,
    domainOwnerPublicKey: "0x04" + "aa".repeat(64),
    tuple: {
      portal: a,
      registry: a,
      registrationController: a,
      namePortal: a,
      accountFactory: a,
      pool: a,
      token: a,
      l2Token: f,
      l2SipaBroadcaster: f,
    },
    claimFpc: { address: f, classId: f },
    l2Classes: { token: f, broadcaster: f },
    salt: f,
    passwordHash: f,
    operator: { address: f, salt: f },
  }
}
test("accepts complete prepared inputs for each supported ClaimFPC operation", () => {
  for (const operation of ["inspect", "deploy", "configure"])
    assertDesiredClaimFpcInput({ ...input(), operation })
})
for (const change of [
  { operation: "unknown" },
  { operator: undefined },
  { salt: "0x1" },
  { passwordHash: "" },
  { l1RpcUrl: undefined },
  { nodeUrl: "file:///tmp/node" },
  { check: "skip" },
  { profileSha256: "" },
  { domainOwnerPublicKey: "0x00" },
  { tuple: { ...input().tuple, registrationController: undefined } },
  { l2Classes: {} },
]) {
  test(`refuses malformed operation input ${JSON.stringify(change)}`, () => {
    expect(() => assertDesiredClaimFpcInput({ ...input(), ...change })).toThrow()
  })
}
test("requires explicit input objects", () => {
  for (const value of [null, [], "", 1]) expect(() => assertDesiredFrontendInput(value)).toThrow()
})
