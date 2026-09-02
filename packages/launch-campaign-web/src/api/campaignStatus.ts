/**
 * The campaign's word on whether a user has earned their tag, signed so account-service can act on
 * it without knowing anything about the campaign's database.
 *
 * account-service issues the reduced (free-tag) schedule only against one of these, so a name is
 * quoted free exactly when the user reached one of the states below, and never because of when
 * they happened to reserve. The signature binds the claim to one bootstrap address and one
 * nameHash, so it cannot be lifted onto another account or spent on a second name.
 *
 * The EIP-712 type below is mirrored byte-for-byte in account-service
 * (`src/services/domain/campaignStatus.ts`); a test on each side pins the digest. Keep them
 * identical or every attestation this issues fails verification there.
 */

import { privateKeyToAccount } from "viem/accounts"
import type { Address, Hex } from "viem"
import { ELIGIBLE_ADDRESS_CATEGORY_ID } from "../../lib/eligibility/constants"
import { FRIENDS_FOR_FREE_TAG } from "../../lib/rewards/constants"
import { dbGet, type Db } from "./db"

/** How a user earned the tag. Both waive the fee; neither waives the deposit floor. */
export const CAMP = {
  /** Proved ownership of a past zk.money deposit address. */
  ZKMONEY: 1,
  /** Brought FRIENDS_FOR_FREE_TAG sign-ups through their invite links. */
  INVITES: 2,
} as const

export type Camp = (typeof CAMP)[keyof typeof CAMP]

/** How long an attestation stands. Long enough for a reserve plus the wallet hand-off, short
 * enough that a leaked one is not a standing free tag. */
export const STATUS_TTL_SECONDS = 24 * 60 * 60

const CAMPAIGN_STATUS_TYPES = {
  CampaignStatus: [
    { name: "subject", type: "address" },
    { name: "nameHash", type: "bytes32" },
    { name: "camp", type: "uint8" },
    { name: "issuedAt", type: "uint256" },
    { name: "expiry", type: "uint256" },
  ],
} as const

export interface CampaignStatusMessage {
  subject: Address
  nameHash: Hex
  camp: number
  issuedAt: bigint
  expiry: bigint
}

/** Never verified on-chain, so the domain carries no verifyingContract. */
export function campaignStatusTypedData(chainId: number, message: CampaignStatusMessage) {
  return {
    domain: { name: "Obsidion Campaign Status", version: "1", chainId },
    primaryType: "CampaignStatus" as const,
    types: CAMPAIGN_STATUS_TYPES,
    message,
  }
}

/**
 * Which camp `userId` is in, or null. Read from the rows that record the achievement itself: the
 * eligibility claim carries a globally unique nullifier, and one invite-signup reward exists per
 * attributed friend. Both are add-only, so a camp is never lost once reached.
 */
export async function resolveCamp(db: Db, userId: string): Promise<Camp | null> {
  const claim = await dbGet<{ one: number }>(
    db,
    `select 1 as "one" from "eligibility_claim" where "user_id" = ? and "category" = ?`,
    [userId, ELIGIBLE_ADDRESS_CATEGORY_ID.ZKMONEY_USER],
  )
  if (claim) return CAMP.ZKMONEY
  const friends = await dbGet<{ n: number | string }>(
    db,
    `select count(*) as "n" from "reward_action" where "user_id" = ? and "type_id" = 'invite-signup'`,
    [userId],
  )
  return Number(friends?.n ?? 0) >= FRIENDS_FOR_FREE_TAG ? CAMP.INVITES : null
}

export interface CampaignStatusAttestation {
  camp: number
  subject: Address
  nameHash: Hex
  issuedAt: string
  expiry: string
  signature: Hex
}

export interface StatusSigner {
  sign(input: { subject: Address; nameHash: Hex; camp: Camp }): Promise<CampaignStatusAttestation>
}

/** Null when no signing key is configured: the campaign then attests nothing and account-service
 * quotes every name the standard schedule. */
export function createStatusSigner(privateKey: string | undefined, chainId: number): StatusSigner | null {
  if (!privateKey) return null
  const account = privateKeyToAccount(privateKey as Hex)
  return {
    async sign({ subject, nameHash, camp }) {
      const issuedAt = BigInt(Math.floor(Date.now() / 1000))
      const expiry = issuedAt + BigInt(STATUS_TTL_SECONDS)
      const message: CampaignStatusMessage = { subject, nameHash, camp, issuedAt, expiry }
      const signature = await account.signTypedData(campaignStatusTypedData(chainId, message))
      return {
        camp,
        subject,
        nameHash,
        issuedAt: issuedAt.toString(),
        expiry: expiry.toString(),
        signature,
      }
    },
  }
}
