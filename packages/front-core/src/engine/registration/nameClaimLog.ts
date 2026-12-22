import type { NameClaimRecord, NameClaims } from "../account/nameClaims"
import { readNameClaimLog } from "@obsidion/sdk"
import type { Address, PublicClient } from "viem"

export interface ConfirmedClaimSubject {
  account: string
  tag: string
  l2Address: string
}

export async function cacheNameClaimFromLog(
  nameClaims: Pick<NameClaims, "put">,
  publicClient: PublicClient,
  registry: Address,
  subject: ConfirmedClaimSubject,
): Promise<NameClaimRecord | null> {
  const log = await readNameClaimLog(publicClient, registry, subject.account as Address)
  if (!log) return null
  const record: NameClaimRecord = {
    address: subject.l2Address,
    handle: subject.tag,
    nameHash: log.nameHash,
    signature: log.signature,
    nonce: log.nonce,
    deadline: log.deadline,
  }
  await nameClaims.put(record)
  return record
}
