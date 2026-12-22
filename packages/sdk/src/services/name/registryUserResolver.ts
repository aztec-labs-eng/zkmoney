import { BaseError, ContractFunctionZeroDataError } from "viem"
import type { Address, Hex, PublicClient } from "viem"
import { AccountMetadataRegistryAbi, NameRegistryAbi } from "@obsidion/l1-contracts/artifacts.js"
import { getBootstrapOwner } from "@obsidion/l1-contracts/account.js"
import {
  getUserRecord,
  hasUserRecord,
  type K1PointArg,
} from "@obsidion/l1-contracts/account_metadata_registry.js"
import { readUserAddress } from "@obsidion/l1-contracts/name_registry.js"
import { chunkedContractEvents } from "../helpers/l1Logs.js"

const ZERO_ADDRESS = "0x0000000000000000000000000000000000000000"

export interface RegistryUserRecord {
  account: Address
  bootstrapOwner: Address
  l2Address: Hex
  sipaStealthPublicKey: K1PointArg
  rollupVersion: bigint
}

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

export type AccountRecordState = "current" | "other" | "none"

export async function accountRecordState(
  publicClient: PublicClient,
  accountMetadataRegistry: Address,
  account: Address,
  l2Address: Hex,
  rollupVersion: bigint,
): Promise<AccountRecordState> {
  if (!(await hasUserRecord(publicClient, accountMetadataRegistry, account))) return "none"
  const record = await getUserRecord(publicClient, accountMetadataRegistry, account)
  return record.rollupVersion === rollupVersion &&
    record.l2Address.toLowerCase() === l2Address.toLowerCase()
    ? "current"
    : "other"
}

export async function readUserL2AddressAt(
  publicClient: PublicClient,
  nameRegistry: Address,
  accountMetadataRegistry: Address,
  nameHash: Hex,
  rollupVersion: bigint,
  blockNumber: bigint,
): Promise<Hex | null> {
  const account = await publicClient.readContract({
    address: nameRegistry,
    abi: NameRegistryAbi,
    functionName: "ownerOf",
    args: [nameHash],
    blockNumber,
  })
  if (account.toLowerCase() === ZERO_ADDRESS) return null
  const registry = {
    address: accountMetadataRegistry,
    abi: AccountMetadataRegistryAbi,
    blockNumber,
  }
  if (
    !(await publicClient.readContract({
      ...registry,
      functionName: "hasUserRecord",
      args: [account],
    }))
  ) {
    return null
  }
  const record = await publicClient.readContract({
    ...registry,
    functionName: "getUserRecord",
    args: [account],
  })
  return record.rollupVersion === rollupVersion ? record.l2Address : null
}

export async function readUserL2AddressHistory(
  publicClient: PublicClient,
  accountMetadataRegistry: Address,
  account: Address,
  range: { fromBlock: bigint; toBlock: bigint },
): Promise<Hex[]> {
  const registry = {
    address: accountMetadataRegistry,
    abi: AccountMetadataRegistryAbi,
    blockNumber: range.fromBlock,
  }
  const [first, logs] = await Promise.all([
    publicClient
      .readContract({ ...registry, functionName: "hasUserRecord", args: [account] })
      .catch((err: unknown) => {
        if (err instanceof BaseError && err.walk((e) => e instanceof ContractFunctionZeroDataError))
          return false
        throw err
      })
      .then((had) =>
        had
          ? publicClient.readContract({
              ...registry,
              functionName: "getUserRecord",
              args: [account],
            })
          : undefined,
      ),
    chunkedContractEvents(
      publicClient,
      {
        address: accountMetadataRegistry,
        abi: AccountMetadataRegistryAbi,
        eventName: "UserRecordUpdated",
        args: { user: account },
      },
      range.fromBlock,
      range.toBlock,
    ),
  ])
  const written = logs
    .map((log) => (log as { args?: { record?: { l2Address?: Hex } } }).args?.record?.l2Address)
    .filter((l2Address): l2Address is Hex => !!l2Address)
  return first ? [first.l2Address, ...written] : written
}
