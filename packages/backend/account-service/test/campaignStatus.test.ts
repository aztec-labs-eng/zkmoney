import { hashTypedData, type Address, type Hex } from "viem"
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts"
import { describe, expect, it } from "vitest"

import {
  CAMP,
  campaignStatusTypedData,
  verifyCampaignStatus,
  type CampaignStatusAttestation,
} from "../src/services/domain/campaignStatus.js"

/**
 * The digest the campaign signs. Recomputed here from the literal type: the two builders are
 * separate implementations, so a change to field order, the type string or the domain on either
 * side must fail here rather than silently rejecting every real attestation.
 */
const PINNED_DIGEST = "0x301fa4ff75c498553729405538a53ff6c141c38a23de2b6e777b194494bd08f9"

const SUBJECT = `0x${"11".repeat(20)}` as Address
const NAME_HASH = `0x${"22".repeat(32)}` as Hex
const CHAIN_ID = 1

const key = generatePrivateKey()
const attester = privateKeyToAccount(key)

async function attest(
  overrides: Partial<CampaignStatusAttestation> = {},
): Promise<CampaignStatusAttestation> {
  const base = {
    camp: CAMP.ZKMONEY as number,
    subject: SUBJECT,
    nameHash: NAME_HASH,
    issuedAt: "1000",
    expiry: String(Math.floor(Date.now() / 1000) + 3600),
  }
  const merged = { ...base, ...overrides }
  const signature = await attester.signTypedData(
    campaignStatusTypedData(CHAIN_ID, {
      subject: merged.subject,
      nameHash: merged.nameHash,
      camp: merged.camp,
      issuedAt: BigInt(merged.issuedAt),
      expiry: BigInt(merged.expiry),
    }),
  )
  return { ...merged, signature, ...overrides } as CampaignStatusAttestation
}

const verify = (attestation: CampaignStatusAttestation, subject = SUBJECT, nameHash = NAME_HASH) =>
  verifyCampaignStatus({
    attestation,
    attesters: [attester.address],
    chainId: CHAIN_ID,
    subject,
    nameHash,
  })

describe("campaignStatusTypedData", () => {
  it("hashes to the digest the campaign pins", () => {
    expect(
      hashTypedData(
        campaignStatusTypedData(CHAIN_ID, {
          subject: SUBJECT,
          nameHash: NAME_HASH,
          camp: CAMP.ZKMONEY,
          issuedAt: 1000n,
          expiry: 2000n,
        }),
      ),
    ).toBe(PINNED_DIGEST)
  })
})

describe("verifyCampaignStatus", () => {
  it("accepts an attestation from a configured attester", async () => {
    expect(await verify(await attest())).toEqual({ ok: true, camp: CAMP.ZKMONEY })
  })

  it("refuses one signed by anybody else", async () => {
    const impostor = privateKeyToAccount(generatePrivateKey())
    const attestation = await attest()
    expect(
      await verifyCampaignStatus({
        attestation,
        attesters: [impostor.address],
        chainId: CHAIN_ID,
        subject: SUBJECT,
        nameHash: NAME_HASH,
      }),
    ).toEqual({ ok: false, reason: "bad_signature" })
  })

  it("refuses one issued to a different subject, so it cannot be lifted onto another caller", async () => {
    const other = `0x${"33".repeat(20)}` as Address
    expect(await verify(await attest(), other)).toEqual({ ok: false, reason: "subject_mismatch" })
  })

  it("refuses one issued for a different name, so it cannot buy a second tag", async () => {
    const otherName = `0x${"44".repeat(32)}` as Hex
    expect(await verify(await attest(), SUBJECT, otherName)).toEqual({
      ok: false,
      reason: "name_mismatch",
    })
  })

  it("refuses an expired attestation", async () => {
    expect(await verify(await attest({ expiry: "1000" }))).toEqual({ ok: false, reason: "expired" })
  })

  it("refuses a camp it does not know", async () => {
    expect(await verify(await attest({ camp: 9 }))).toEqual({ ok: false, reason: "unknown_camp" })
  })

  it("refuses a tampered camp, since the signature covers it", async () => {
    const attestation = await attest()
    expect(await verify({ ...attestation, camp: CAMP.INVITES })).toEqual({
      ok: false,
      reason: "bad_signature",
    })
  })

  it("refuses everything when no attester is configured", async () => {
    expect(
      await verifyCampaignStatus({
        attestation: await attest(),
        attesters: [],
        chainId: CHAIN_ID,
        subject: SUBJECT,
        nameHash: NAME_HASH,
      }),
    ).toEqual({ ok: false, reason: "bad_signature" })
  })
})
