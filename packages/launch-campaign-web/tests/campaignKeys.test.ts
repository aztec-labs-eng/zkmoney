import { deriveMskHexFromPrf } from "@obsidion/passkey-web"
import { namehash } from "viem/ens"
import { describe, expect, it } from "vitest"
import {
  composeWireNameHash,
  deriveCampaignBootstrapKey,
} from "../src/registration/campaignKeys"

describe("deriveMskHexFromPrf (the package's derivation, the campaign's drift guard)", () => {
  it("reduces a fixed 32-byte PRF to the hex the campaign's own derivation always produced", () => {
    // 0x07…07 is below the BN254 order, so the reduction is the identity here; pinned so a change
    // in the package that silently altered the reduction would derive a DIFFERENT account.
    const prf = new Uint8Array(32).fill(7)
    expect(deriveMskHexFromPrf(prf)).toBe(`0x${"07".repeat(32)}`)
  })

  it("rejects a PRF output that isn't exactly 32 bytes", () => {
    expect(() => deriveMskHexFromPrf(new Uint8Array(31))).toThrow(/32 bytes/)
    expect(() => deriveMskHexFromPrf(new Uint8Array(33))).toThrow(/32 bytes/)
  })
})

describe("deriveCampaignBootstrapKey", () => {
  it("uses the wallet's oxide:l1-bootstrap label (pinned EOA — any drift breaks the /claim hand-off)", () => {
    // deriveBootstrapKey(msk, "oxide:l1-bootstrap") — @obsidion/front-core oxideAccountKeys.ts. This
    // EOA is the CREATE2 seed for the OxideAccount AND the account-service keyId, so it MUST equal
    // what the wallet derives from the same MSK.
    const msk = deriveMskHexFromPrf(new Uint8Array(32).fill(7))
    expect(deriveCampaignBootstrapKey(msk).address).toBe(
      "0xABebE3ce3c1382633b13f0EE11e3E07CbA852C58",
    )
  })

  it("is deterministic in the MSK and yields a valid secp256k1 address", () => {
    const msk = deriveMskHexFromPrf(new Uint8Array(32).fill(9))
    const a = deriveCampaignBootstrapKey(msk)
    const b = deriveCampaignBootstrapKey(msk)
    expect(a.address).toBe(b.address)
    expect(a.address).toMatch(/^0x[0-9a-fA-F]{40}$/)
  })

  it("different MSKs derive different bootstrap addresses", () => {
    const mskA = deriveMskHexFromPrf(new Uint8Array(32).fill(3))
    const mskB = deriveMskHexFromPrf(new Uint8Array(32).fill(4))
    expect(deriveCampaignBootstrapKey(mskA).address).not.toBe(
      deriveCampaignBootstrapKey(mskB).address,
    )
  })

  it("can sign a raw digest (the account-service request-auth shape)", async () => {
    const msk = deriveMskHexFromPrf(new Uint8Array(32).fill(5))
    const bootstrap = deriveCampaignBootstrapKey(msk)
    const signature = await bootstrap.sign({ hash: `0x${"ab".repeat(32)}` })
    expect(signature).toMatch(/^0x[0-9a-f]{130}$/)
  })
})

describe("composeWireNameHash", () => {
  it("matches viem's own namehash over the composed FQDN (a pure wrapper, byte-identical)", () => {
    expect(composeWireNameHash("alice", "oxidestaging.eth")).toBe(
      namehash("alice.oxidestaging.eth"),
    )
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
