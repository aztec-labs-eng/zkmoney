/**
 * Recover a device's ClaimFPC eligibility witness from L1.
 *
 * `AccountRegistry._consumeDomainAuth` emits `NameClaimed(userAddress, nameHash, nonce, deadline,
 * signature)` on every name-hash claim, which is the whole durable half of the
 * `subscribe_with_name_claim` witness — the other half (bootstrap pubkey + L2 binding signature) is
 * derived from the device's master key on every call. So any client holding the MSK can rebuild the
 * witness from the chain, and the artifacts never need to survive in local storage: a browser wipe
 * or a ClaimFPC redeploy costs one log query, not the account's sponsored fees.
 *
 * Reading the chain rather than account-service's claim ledger is deliberate. The ledger holds the
 * same values and replays them idempotently, but that path is credential-gated and would make fee
 * eligibility a trusted-server property.
 */

import { getAbiItem, type Address, type Hex, type PublicClient } from "viem"
import { AccountRegistryAbi, getUser } from "@oxide/l1-contracts"

const NAME_CLAIMED_EVENT = getAbiItem({ abi: AccountRegistryAbi, name: "NameClaimed" })

/** The L1-sourced half of the eligibility witness. */
export interface NameClaimLogRecord {
  /** The Registry node the domain owner authorized — feeds the witness directly, no tag needed. */
  nameHash: Hex
  nonce: string
  deadline: string
  /** Domain-owner secp256k1 signature over the EIP-712 NameClaim. */
  signature: Hex
}

/**
 * The live `NameClaimed` record for `oxideAccount`, or `null` when the account never claimed a name
 * on this Registry.
 *
 * `_consumeDomainAuth` also fires on name CHANGES, so an account can have several logs and only the
 * newest is the live binding. The result is cross-checked against the account's current `nameHash`
 * so a superseded claim can never be handed to `subscribe_with_name_claim` — its signature covers a
 * name the account no longer owns.
 *
 * `fromBlock` bounds the scan: pass the Registry's deployment block where it is known, since public
 * RPCs cap `eth_getLogs` ranges.
 */
export async function readNameClaimLog(
  publicClient: PublicClient,
  registry: Address,
  oxideAccount: Address,
  fromBlock: bigint | "earliest" = "earliest",
): Promise<NameClaimLogRecord | null> {
  const user = await getUser(publicClient, registry, oxideAccount)
  if (!user.nameHash || /^0x0*$/.test(user.nameHash)) return null

  const logs = await publicClient.getLogs({
    address: registry,
    event: NAME_CLAIMED_EVENT,
    args: { userAddress: oxideAccount, nameHash: user.nameHash },
    fromBlock,
    toBlock: "latest",
  })
  const latest = logs.at(-1)
  if (!latest?.args) return null

  const { nameHash, nonce, deadline, signature } = latest.args as {
    nameHash?: Hex
    nonce?: bigint
    deadline?: bigint
    signature?: Hex
  }
  if (!nameHash || nonce === undefined || deadline === undefined || !signature) return null

  return {
    nameHash,
    nonce: nonce.toString(),
    deadline: deadline.toString(),
    signature,
  }
}
