import { namehash } from "viem/ens"
import { describe, expect, it } from "vitest"
import {
  MSK_PRF_SALT,
  composeWireNameHash,
  deriveCampaignBootstrapKey,
  deriveCampaignMsk,
} from "../src/registration/campaignKeys"

describe("MSK_PRF_SALT", () => {
  it("is exactly 32 bytes (WebAuthn PRF inputs must be)", () => {
    expect(MSK_PRF_SALT.length).toBe(32)
  })

  it("is byte-identical to the wallet's MSK_PRF_SALT so one passkey derives one account", () => {
    // SHA-256("obsidion.wallet.msk.prf.salt.v1"), pinned here independently of @obsidion/core. A drift
    // silently derives a DIFFERENT account for the same passkey, breaking the campaign→wallet hand-off.
    expect(Buffer.from(MSK_PRF_SALT).toString("hex")).toBe(
      "a8e51261f6a147fd70b4506ac31275c61255aa4054b8fb72c169a180242fbbc6",
    )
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
  it("uses the wallet's oxide:l1-bootstrap label (pinned EOA — any drift breaks the /claim hand-off)", () => {
    // deriveBootstrapKey(msk, "oxide:l1-bootstrap") — @obsidion/front-core oxideAccountKeys.ts. This
    // EOA is the CREATE2 seed for the OxideAccount AND the account-service keyId, so it MUST equal
    // what the wallet derives from the same MSK; the old "zk.money:campaign-bootstrap" label did not.
    const msk = deriveCampaignMsk(new Uint8Array(32).fill(7))
    expect(deriveCampaignBootstrapKey(msk).address).toBe(
      "0xABebE3ce3c1382633b13f0EE11e3E07CbA852C58",
    )
  })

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
