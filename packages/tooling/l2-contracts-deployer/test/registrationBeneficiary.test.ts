import { afterEach, describe, expect, it } from "vitest"
import { beneficiaryPlan, resolveDomainOwnerSigner } from "../src/registrationBeneficiary.js"

const ANVIL_KEY = "0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80"
const ANVIL_ADDRESS = "0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266"

describe("beneficiaryPlan", () => {
  it("skips a manifest without a funder", () => {
    expect(beneficiaryPlan(undefined, false)).toBe("no-funder")
    expect(beneficiaryPlan("0x0000000000000000000000000000000000000000", false)).toBe("no-funder")
  })

  it("adds only a funder that is missing", () => {
    expect(beneficiaryPlan(ANVIL_ADDRESS, true)).toBe("allowlisted")
    expect(beneficiaryPlan(ANVIL_ADDRESS, false)).toBe("add")
  })
})

describe("resolveDomainOwnerSigner", () => {
  const saved = { ...process.env }
  afterEach(() => {
    process.env = { ...saved }
  })

  it("returns no signer without a key", async () => {
    delete process.env.CLAIM_FPC_DOMAIN_OWNER_KMS_KEY_ARN
    delete process.env.OXIDE_ACCOUNT_DOMAIN_OWNER_PRIVATE_KEY
    expect(await resolveDomainOwnerSigner({})).toBeUndefined()
  })

  it("signs with the private key when no KMS key is set", async () => {
    delete process.env.CLAIM_FPC_DOMAIN_OWNER_KMS_KEY_ARN
    process.env.OXIDE_ACCOUNT_DOMAIN_OWNER_PRIVATE_KEY = ANVIL_KEY
    expect((await resolveDomainOwnerSigner({}))?.address).toBe(ANVIL_ADDRESS)
  })
})
