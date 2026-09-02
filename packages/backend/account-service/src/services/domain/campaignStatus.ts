/**
 * Verifies the campaign's signed word that a user earned their tag.
 *
 * The reduced (free-tag) schedule is issued against one of these and nothing else, so a name is
 * quoted free exactly when the campaign says the user reached a qualifying state. The signature
 * binds the claim to one bootstrap address and one nameHash: it cannot be lifted onto another
 * caller, and it cannot be spent on a second name.
 *
 * The EIP-712 type below is mirrored byte-for-byte in the campaign
 * (`packages/launch-campaign-web/src/api/campaignStatus.ts`), the same local-builder discipline
 * `registrationTerms.ts` follows. A test pins the digest on each side; keep them identical or every
 * attestation the campaign issues fails here.
 */

import { verifyTypedData, type Address, type Hex } from "viem"

/** How a user earned the tag. Both waive the fee; neither waives the deposit floor. */
export const CAMP = {
  ZKMONEY: 1,
  INVITES: 2,
} as const

export type Camp = (typeof CAMP)[keyof typeof CAMP]

const CAMPAIGN_STATUS_TYPES = {
  CampaignStatus: [
    { name: "subject", type: "address" },
    { name: "nameHash", type: "bytes32" },
    { name: "camp", type: "uint8" },
    { name: "issuedAt", type: "uint256" },
    { name: "expiry", type: "uint256" },
  ],
} as const

export interface CampaignStatusAttestation {
  camp: number
  subject: Address
  nameHash: Hex
  issuedAt: string
  expiry: string
  signature: Hex
}

/** Never verified on-chain, so the domain carries no verifyingContract. */
export function campaignStatusTypedData(
  chainId: number,
  message: {
    subject: Address
    nameHash: Hex
    camp: number
    issuedAt: bigint
    expiry: bigint
  },
) {
  return {
    domain: { name: "Obsidion Campaign Status", version: "1", chainId },
    primaryType: "CampaignStatus" as const,
    types: CAMPAIGN_STATUS_TYPES,
    message,
  }
}

export type CampaignStatusRejection =
  | "unknown_camp"
  | "subject_mismatch"
  | "name_mismatch"
  | "expired"
  | "bad_signature"

export type CampaignStatusResult =
  | { ok: true; camp: Camp }
  | { ok: false; reason: CampaignStatusRejection }

const CAMPS: number[] = Object.values(CAMP)

/**
 * Checks an attestation against the request it arrived with. `subject` MUST be the address the
 * credential gate recovered, never the caller's self-declared keyId — otherwise one user's
 * attestation is spendable by anyone who copies it.
 */
export async function verifyCampaignStatus(input: {
  attestation: CampaignStatusAttestation
  attesters: Address[]
  chainId: number
  subject: Address
  nameHash: Hex
  nowSeconds?: number
}): Promise<CampaignStatusResult> {
  const { attestation, attesters, chainId, subject, nameHash } = input
  const now = input.nowSeconds ?? Math.floor(Date.now() / 1000)

  if (!CAMPS.includes(attestation.camp)) return { ok: false, reason: "unknown_camp" }
  if (attestation.subject.toLowerCase() !== subject.toLowerCase()) {
    return { ok: false, reason: "subject_mismatch" }
  }
  if (attestation.nameHash.toLowerCase() !== nameHash.toLowerCase()) {
    return { ok: false, reason: "name_mismatch" }
  }
  if (!/^\d+$/.test(attestation.expiry) || Number(attestation.expiry) <= now) {
    return { ok: false, reason: "expired" }
  }

  const typedData = campaignStatusTypedData(chainId, {
    subject: attestation.subject,
    nameHash: attestation.nameHash,
    camp: attestation.camp,
    issuedAt: BigInt(attestation.issuedAt),
    expiry: BigInt(attestation.expiry),
  })
  for (const attester of attesters) {
    const valid = await verifyTypedData({
      ...typedData,
      address: attester,
      signature: attestation.signature,
    }).catch(() => false)
    if (valid) return { ok: true, camp: attestation.camp as Camp }
  }
  return { ok: false, reason: "bad_signature" }
}
