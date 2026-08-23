import { namehash } from "viem/ens"
import { describe, expect, it } from "vitest"
import {
  CAMPAIGN_MSK_PRF_SALT,
  composeWireNameHash,
  deriveCampaignBootstrapKey,
  deriveCampaignMsk,
} from "../src/registration/campaignKeys"

describe("CAMPAIGN_MSK_PRF_SALT", () => {
  it("is exactly 32 bytes (WebAuthn PRF inputs must be)", () => {
    expect(CAMPAIGN_MSK_PRF_SALT.length).toBe(32)
  })
})

describe("deriveCampaignMsk", () => {
  it("rejects a PRF output that isn't exactly 32 bytes", () => {
    expect(() => deriveCampaignMsk(new Uint8Array(31))).toThrow(/32 bytes/)
    expect(() => deriveCampaignMsk(new Uint8Array(33))).toThrow(/32 bytes/)
  })

  it("is deterministic and produces a 32-byte hex scalar", () => {
    const prf = new Uint8Array(32).fill(7)
    const a = deriveCampaignMsk(prf)
    const b = deriveCampaignMsk(prf)
    expect(a).toBe(b)
    expect(a).toMatch(/^0x[0-9a-f]{64}$/)
  })

  it("different PRF outputs derive different MSKs", () => {
    const a = deriveCampaignMsk(new Uint8Array(32).fill(1))
    const b = deriveCampaignMsk(new Uint8Array(32).fill(2))
    expect(a).not.toBe(b)
  })
})

describe("deriveCampaignBootstrapKey", () => {
  it("is deterministic in the MSK and yields a valid secp256k1 address", () => {
    const msk = deriveCampaignMsk(new Uint8Array(32).fill(9))
    const a = deriveCampaignBootstrapKey(msk)
    const b = deriveCampaignBootstrapKey(msk)
    expect(a.address).toBe(b.address)
    expect(a.address).toMatch(/^0x[0-9a-fA-F]{40}$/)
  })

  it("different MSKs derive different bootstrap addresses", () => {
    const mskA = deriveCampaignMsk(new Uint8Array(32).fill(3))
    const mskB = deriveCampaignMsk(new Uint8Array(32).fill(4))
    expect(deriveCampaignBootstrapKey(mskA).address).not.toBe(
      deriveCampaignBootstrapKey(mskB).address,
    )
  })

  it("can sign a raw digest (the account-service request-auth shape)", async () => {
    const msk = deriveCampaignMsk(new Uint8Array(32).fill(5))
    const bootstrap = deriveCampaignBootstrapKey(msk)
    const signature = await bootstrap.sign({ hash: `0x${"ab".repeat(32)}` })
    expect(signature).toMatch(/^0x[0-9a-f]{130}$/)
  })
})

describe("composeWireNameHash", () => {
  it("matches viem's own namehash over the composed FQDN (a pure wrapper, byte-identical)", () => {
    expect(composeWireNameHash("alice", "oxidestaging.eth")).toBe(namehash("alice.oxidestaging.eth"))
  })

  it("is idempotent when the tag already carries the domain suffix", () => {
    expect(composeWireNameHash("alice.oxidestaging.eth", "oxidestaging.eth")).toBe(
      composeWireNameHash("alice", "oxidestaging.eth"),
    )
  })

  it("rejects an empty tag or domain", () => {
    expect(() => composeWireNameHash("", "oxidestaging.eth")).toThrow(/empty tag/)
    expect(() => composeWireNameHash("   ", "oxidestaging.eth")).toThrow(/empty tag/)
    expect(() => composeWireNameHash("alice", "")).toThrow(/empty ensDomain/)
  })
})
