/**
 * `resolveDomainOwnerPubKey`'s KMS branch: the pubkey ClaimFPC binds immutably comes straight from
 * the signing key (`GetPublicKey`), so the parse and the fail-fast key-spec check are what stand
 * between a mistyped ARN and an FPC that rejects every NameClaim.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

const kmsSend = vi.fn()
vi.mock("@aws-sdk/client-kms", () => ({
  KMSClient: vi.fn(() => ({ send: kmsSend })),
  GetPublicKeyCommand: vi.fn((input) => ({ input })),
}))

import { resolveDomainOwnerPubKey } from "../src/claimFpcConfig.js"

const KEY_ARN = "arn:aws:kms:eu-west-2:111122223333:key/aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee"
const X = Buffer.alloc(32, 0x11)
const Y = Buffer.alloc(32, 0x22)
// DER SubjectPublicKeyInfo: the parser only relies on the last 65 bytes being 0x04 || X || Y.
const SPKI = Buffer.concat([Buffer.alloc(23, 0x30), Buffer.from([0x04]), X, Y])

function kmsResponds(overrides: Record<string, unknown> = {}) {
  kmsSend.mockResolvedValue({
    PublicKey: new Uint8Array(SPKI),
    KeySpec: "ECC_SECG_P256K1",
    ...overrides,
  })
}

describe("resolveDomainOwnerPubKey via KMS", () => {
  beforeEach(() => {
    kmsSend.mockReset()
    process.env.CLAIM_FPC_DOMAIN_OWNER_KMS_KEY_ARN = KEY_ARN
  })
  afterEach(() => {
    delete process.env.CLAIM_FPC_DOMAIN_OWNER_KMS_KEY_ARN
    delete process.env.CLAIM_FPC_DOMAIN_OWNER_PUBKEY
  })

  it("returns the uncompressed 0x04||x||y pubkey from GetPublicKey", async () => {
    kmsResponds()
    const pubkey = await resolveDomainOwnerPubKey({})
    expect(pubkey).toBe(`0x04${X.toString("hex")}${Y.toString("hex")}`)
  })

  it("prefers an explicit pin over the KMS key", async () => {
    process.env.CLAIM_FPC_DOMAIN_OWNER_PUBKEY = "0x04deadbeef"
    expect(await resolveDomainOwnerPubKey({})).toBe("0x04deadbeef")
    expect(kmsSend).not.toHaveBeenCalled()
  })

  it("rejects a non-secp256k1 key", async () => {
    kmsResponds({ KeySpec: "ECC_NIST_P256" })
    await expect(resolveDomainOwnerPubKey({})).rejects.toThrow(/ECC_SECG_P256K1/)
  })

  it("rejects an SPKI without the uncompressed-point marker", async () => {
    kmsResponds({ PublicKey: new Uint8Array(Buffer.alloc(88, 0x30)) })
    await expect(resolveDomainOwnerPubKey({})).rejects.toThrow(/uncompressed/)
  })
})

describe("resolveDomainOwnerPubKey via the account service", () => {
  const fetchMock = vi.fn()

  beforeEach(() => {
    delete process.env.CLAIM_FPC_DOMAIN_OWNER_KMS_KEY_ARN
    delete process.env.CLAIM_FPC_DOMAIN_OWNER_PUBKEY
    delete process.env.OXIDE_ACCOUNT_DOMAIN_OWNER_PRIVATE_KEY
    fetchMock.mockReset()
    fetchMock.mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => ({ domainOwnerPubKey: "0x04feed" }),
    })
    vi.stubGlobal("fetch", fetchMock)
  })
  afterEach(() => vi.unstubAllGlobals())

  it.each(["https://account.example", "https://account.example/", "https://host/account/"])(
    "requests one /domain/info path from the service root %s",
    async (root) => {
      expect(await resolveDomainOwnerPubKey({ accountServiceUrl: root })).toBe("0x04feed")
      expect(new URL(String(fetchMock.mock.calls[0]?.[0])).pathname).toMatch(
        /^\/(account\/)?domain\/info$/,
      )
    },
  )

  it("refuses when no key source is configured and no service is given", async () => {
    await expect(resolveDomainOwnerPubKey({})).rejects.toThrow(/cannot resolve the domain owner/)
    expect(fetchMock).not.toHaveBeenCalled()
  })
})
