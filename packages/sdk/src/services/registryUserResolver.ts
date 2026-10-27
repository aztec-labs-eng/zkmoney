/**
 * Registry user-record read — the forward-resolution primitive behind
 * send-to-tag. Names and metadata sit in separate registries, so this composes
 * `readUserAddress` on the NameRegistry (nameHash → account address) with
 * `getUserRecord` on the AccountMetadataRegistry (account address → UserRecord),
 * returning the recipient's on-chain record or `null` when the name resolves to
 * nothing.
 *
 * Lives in sdk because these are contract reads; front-core never originates a
 * contract call — it composes this primitive with the wire-nameHash builder in
 * `RegistryTagResolver`.
 */

import type { Address, Hex, PublicClient } from "viem"
import {
  AccountMetadataRegistryAbi,
  getBootstrapOwner,
  getUserRecord,
  hasUserRecord,
  readUserAddress,
  type K1PointArg,
} from "@oxide/l1-contracts"
import { chunkedContractEvents } from "./l1Logs.js"

const ZERO_ADDRESS = "0x0000000000000000000000000000000000000000"

export interface RegistryUserRecord {
  /** The recipient's L1 OxideAccount address (resolved from `nameHash`). */
  account: Address
  /**
   * The account's bootstrap EOA (`OxideAccount.bootstrapOwner()`). The wallet associates this
   * address with its XMTP inbox, so it is the recipient's messaging address.
   */
  bootstrapOwner: Address
  /** The recipient's Aztec L2 account address (32-byte field element as hex). */
  l2Address: Hex
  /**
   * The recipient's secp256k1 SIPA deposit key (`K1Point`, x‖y serialization)
   * used to derive stealth deposit addresses. This is NOT the legacy Aztec
   * `masterTaggingPublicKey` — different key, different curve (secp256k1 vs
   * Grumpkin), different serialization. The old field name must never be reused
   * for this value.
   */
  sipaStealthPublicKey: K1PointArg
  /** Rollup the record is scoped to; a mismatch means the recipient is stale. */
  rollupVersion: bigint
}

/**
 * Read the user record `nameHash` resolves to. Returns `null` ONLY for a
 * permanent absence — the name owns no account, or that account carries no
 * record in the AccountMetadataRegistry; any RPC / transport failure propagates
 * as a throw. The forward-resolution contract treats null as absence and a
 * throw as a retryable transport error, so the two must never be conflated.
 *
 * The `hasUserRecord` probe is load-bearing: `getUserRecord` REVERTS for an
 * account with no record, and at the call site a revert is indistinguishable
 * from a transport failure.
 */
export async function readUserByNameHash(
  publicClient: PublicClient,
  nameRegistry: Address,
  accountMetadataRegistry: Address,
  nameHash: Hex,
): Promise<RegistryUserRecord | null> {
  const account = await readUserAddress(publicClient, nameRegistry, nameHash)
  if (account.toLowerCase() === ZERO_ADDRESS) return null
  if (!(await hasUserRecord(publicClient, accountMetadataRegistry, account))) return null
  const [record, bootstrapOwner] = await Promise.all([
    getUserRecord(publicClient, accountMetadataRegistry, account),
    getBootstrapOwner(publicClient, account),
  ])
  return {
    account,
    bootstrapOwner,
    l2Address: record.l2Address,
    sipaStealthPublicKey: record.publicKey,
    rollupVersion: record.rollupVersion,
  }
}

/** Whether `account`'s record names another L2 account or rollup. An account with no record reads false. */
export async function recordNamesOtherAccount(
  publicClient: PublicClient,
  accountMetadataRegistry: Address,
  account: Address,
  l2Address: Hex,
  rollupVersion: bigint,
): Promise<boolean> {
  if (!(await hasUserRecord(publicClient, accountMetadataRegistry, account))) return false
  const record = await getUserRecord(publicClient, accountMetadataRegistry, account)
  return (
    record.rollupVersion !== rollupVersion ||
    record.l2Address.toLowerCase() !== l2Address.toLowerCase()
  )
}

/**
 * The L2 address `nameHash`'s account last recorded on `rollupVersion`, from the account's
 * `UserRecordUpdated` history: once the account moves rollup, its record names only the new one.
 * `range` must start at or before the registry's first record on that rollup. Null when the name
 * owns no account or the account never recorded that rollup; a transport failure throws.
 */
export async function readUserL2AddressOnRollup(
  publicClient: PublicClient,
  nameRegistry: Address,
  accountMetadataRegistry: Address,
  nameHash: Hex,
  rollupVersion: bigint,
  range: { fromBlock: bigint; toBlock: bigint },
): Promise<Hex | null> {
  const account = await readUserAddress(publicClient, nameRegistry, nameHash)
  if (account.toLowerCase() === ZERO_ADDRESS) return null
  const logs = await chunkedContractEvents(
    publicClient,
    {
      address: accountMetadataRegistry,
      abi: AccountMetadataRegistryAbi,
      eventName: "UserRecordUpdated",
      args: { user: account },
    },
    range.fromBlock,
    range.toBlock,
  )
  let l2Address: Hex | null = null
  for (const log of logs) {
    const record = (log as { args?: { record?: { l2Address: Hex; rollupVersion: bigint } } }).args
      ?.record
    if (record?.rollupVersion === rollupVersion) l2Address = record.l2Address
  }
  return l2Address
}
