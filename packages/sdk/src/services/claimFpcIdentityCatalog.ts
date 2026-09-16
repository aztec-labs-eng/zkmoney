import { NO_FROM } from "@aztec/aztec.js/account"
import { Contract } from "@aztec/aztec.js/contracts"
import { AztecAddress } from "@aztec/stdlib/aztec-address"
import {
  ContractService,
  DEFAULT_CONTRACTS,
  ensureContractRegisteredInPXE,
} from "@obsidion/contracts"

import type { ObsidionWallet } from "../obsidion/ObsidionWallet.js"

export class ClaimFpcCatalogUnavailableError extends Error {
  constructor(reason: string) {
    super(`the ClaimFPC identity catalog cannot be read: ${reason}`)
    this.name = "ClaimFpcCatalogUnavailableError"
  }
}

export interface ClaimFpcIdentityBinding {
  fpcAddress: string
  accountFactory: string
  implementation: string
  namePortal: string
}

export interface ClaimFpcConfigFields {
  factory_address: bigint
  implementation_address: bigint
  name_portal_address: bigint
}

const L1_ADDRESS_HEX_DIGITS = 40

export function fieldToL1Address(value: bigint): string {
  const hex = value.toString(16)
  if (hex.length > L1_ADDRESS_HEX_DIGITS) {
    throw new Error(`ClaimFPC config holds 0x${hex}, which is wider than an L1 address`)
  }
  return `0x${hex.padStart(L1_ADDRESS_HEX_DIGITS, "0")}`
}

export function identityBindingFromConfig(
  fpcAddress: string,
  config: ClaimFpcConfigFields,
): ClaimFpcIdentityBinding {
  return {
    fpcAddress,
    accountFactory: fieldToL1Address(config.factory_address),
    implementation: fieldToL1Address(config.implementation_address),
    namePortal: fieldToL1Address(config.name_portal_address),
  }
}

const L2_ADDRESS = /^0[xX][0-9a-fA-F]{64}$/

export function claimFpcCatalogAddresses(
  currentAddress: AztecAddress | undefined,
  meta: Record<string, unknown> | undefined,
): string[] {
  const published = meta?.retired
  if (published !== undefined && !Array.isArray(published)) {
    throw new ClaimFpcCatalogUnavailableError(
      `the profile's retired ClaimFPC list is ${typeof published}, not a list`,
    )
  }
  const retired = (published ?? []) as unknown[]
  const retiredAddresses = retired.map((entry, index) => {
    const address = (entry as { address?: unknown } | null)?.address
    if (typeof address !== "string" || !L2_ADDRESS.test(address)) {
      throw new ClaimFpcCatalogUnavailableError(
        `retired ClaimFPC entry ${index} names no well-formed address (${JSON.stringify(address)})`,
      )
    }
    return address
  })
  const addresses = [
    ...(currentAddress ? [currentAddress.toString()] : []),
    ...retiredAddresses,
  ]
  const seen = new Set<string>()
  const distinct = addresses.filter((address) => {
    const key = address.toLowerCase()
    if (seen.has(key)) return false
    seen.add(key)
    return true
  })
  if (distinct.length === 0) {
    throw new ClaimFpcCatalogUnavailableError(
      "this profile publishes no ClaimFPC, so no generation can say which account this key owns",
    )
  }
  return distinct
}

export async function readClaimFpcIdentityBinding(
  wallet: ObsidionWallet,
  contractService: ContractService,
  fpcAddress: string,
): Promise<ClaimFpcIdentityBinding> {
  try {
    return await readConfig(wallet, contractService, fpcAddress)
  } catch (error) {
    if (error instanceof ClaimFpcCatalogUnavailableError) throw error
    const reason = error instanceof Error ? error.message : String(error)
    throw new ClaimFpcCatalogUnavailableError(`${fpcAddress} does not answer: ${reason}`)
  }
}

async function readConfig(
  wallet: ObsidionWallet,
  contractService: ContractService,
  fpcAddress: string,
): Promise<ClaimFpcIdentityBinding> {
  const address = AztecAddress.fromStringUnsafe(fpcAddress)
  const artifact = await contractService.getArtifactForContract(DEFAULT_CONTRACTS.claimFpc, address)
  await ensureContractRegisteredInPXE(wallet.pxe, wallet.node, address, () =>
    Promise.resolve(artifact),
  )
  const sim = await Contract.at(address, artifact, wallet)
    .methods.get_config!()
    .simulate({ from: NO_FROM })
  return identityBindingFromConfig(fpcAddress, sim.result as ClaimFpcConfigFields)
}

export async function readClaimFpcIdentityCatalog(
  wallet: ObsidionWallet,
  contractService: ContractService,
): Promise<ClaimFpcIdentityBinding[]> {
  const { address, meta } = await contractService
    .getContractRecord(DEFAULT_CONTRACTS.claimFpc)
    .catch((error: unknown) => {
      const reason = error instanceof Error ? error.message : String(error)
      throw new ClaimFpcCatalogUnavailableError(`the profile's ClaimFPC record: ${reason}`)
    })
  const addresses = claimFpcCatalogAddresses(address, meta)
  return Promise.all(
    addresses.map((fpcAddress) => readClaimFpcIdentityBinding(wallet, contractService, fpcAddress)),
  )
}
