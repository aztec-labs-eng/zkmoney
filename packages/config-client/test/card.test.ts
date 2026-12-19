import { describe, expect, it } from "vitest"
import { cardProgramSchema } from "../src/card.js"
const digest = `0x${"1".repeat(64)}`
const program = {
  programId: "00000000-0000-4000-8000-000000000001",
  gatewayUrl: "https://card.example",
  audience: "wallet",
  chain: "31337",
  gatewaySigningKey: digest,
  derivation: "card-v1",
  deployment: {
    vaultClassId: digest,
    configurationHash: digest,
    verifier: digest,
    token: digest,
    registry: digest,
  },
  provider: {
    profile: "test-only",
    capabilityEvidence: digest,
    applications: false,
    confidentialPresentation: false,
    disputes: false,
  },
  credential: { profile: "test-only", verifierEvidence: digest },
  asset: { symbol: "USD", decimals: 2 },
}
describe("card program profile", () => {
  it("requires explicit deployment and provider evidence before a profile can enable access", () => {
    expect(cardProgramSchema.parse(program)).toEqual(program)
    expect(cardProgramSchema.safeParse({ ...program, credential: undefined }).success).toBe(false)
    expect(
      cardProgramSchema.safeParse({
        ...program,
        provider: { ...program.provider, capabilityEvidence: undefined },
      }).success,
    ).toBe(false)
  })
  it.each([
    "http://card.example",
    "javascript:alert(1)",
    "http://localhost.evil.test",
    "https://card.example/prefix",
    "https://card.example/?secret=1",
  ])("rejects an insecure remote gateway: %s", (gatewayUrl) => {
    expect(cardProgramSchema.safeParse({ ...program, gatewayUrl }).success).toBe(false)
  })
})

const native = {
  profile: "native_secp256k1_v1_candidate",
  protocolVersion: digest,
  programConfigHash: digest,
  registry: { address: digest, classId: digest },
  domain: { chainId: digest, rollupId: digest, programIdHash: digest, settlementBuffer: digest },
  keys: [
    { revision: btoa("opaque/key-revision"), keyId: 7, publicKeyX: digest, publicKeyY: digest },
  ],
}
it("keeps candidate signing metadata explicit and the key revision opaque", () => {
  const parsed = cardProgramSchema.parse({ ...program, fastWithdrawal: native })
  expect(parsed.fastWithdrawal?.keys[0]?.revision).toBe(native.keys[0]!.revision)
  expect(parsed.fastWithdrawal?.keys[0]?.keyId).toBe(7)
  expect(cardProgramSchema.parse(program).fastWithdrawal).toBeUndefined()
})
it.each([
  { ...native, profile: "production" },
  { ...native, registry: undefined },
  { ...native, programConfigHash: undefined },
  { ...native, keys: [] },
  { ...native, keys: [{ ...native.keys[0], keyId: 0 }] },
  { ...native, keys: [{ ...native.keys[0], keyId: 0x100000000 }] },
  { ...native, keys: [{ ...native.keys[0], revision: "7" }] },
  { ...native, keys: [native.keys[0], native.keys[0]] },
])("rejects incomplete or ambiguous native deployment metadata", (fastWithdrawal) => {
  expect(cardProgramSchema.safeParse({ ...program, fastWithdrawal }).success).toBe(false)
})
