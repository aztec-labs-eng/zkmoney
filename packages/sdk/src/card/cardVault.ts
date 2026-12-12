/**
 * A card Vault's address and keys, and how to find the account's Vaults on chain. The constructor
 * arguments hold no L2 account address and the deployer is zero, so the MSK and the program's
 * config give every Vault address.
 */
import { AztecAddress } from "@aztec-labs/aztec.js/addresses"
import type { ContractArtifact } from "@aztec-labs/aztec.js/abi"
import type { Fr } from "@aztec-labs/aztec.js/fields"
import {
  getContractInstanceFromInstantiationParams,
  SerializableContractInstance,
  type ContractInstanceWithAddress,
} from "@aztec-labs/stdlib/contract"
import { computeSiloedPrivateInitializationNullifier } from "@aztec-labs/stdlib/hash"
import { deriveKeys, type PublicKeys } from "@aztec-labs/stdlib/keys"
import type { AztecNode } from "@aztec-labs/stdlib/interfaces/client"
import { MerkleTreeId } from "@aztec-labs/stdlib/trees"
import { deriveCardKeys, MAX_VAULT_INDEXES, type CardKeys } from "./cardKeys.js"

/**
 * What a Vault's constructor takes besides the account's own keys. Two programs that differ in
 * any field give different Vault addresses, so a device checks every program it knows.
 */
export interface CardProgram {
  /** The Oxide token the Vault holds. */
  token: string
  cardConfig: string
  settlementAccount: string
  /** The Vault's per-day cap on `settle`, in token base units. */
  rateCap: bigint
  /** The caps a new Vault starts with, per transaction and per day. */
  capsTxn: bigint
  capsDay: bigint
}

export interface CardVault {
  keys: CardKeys
  program: CardProgram
  instance: ContractInstanceWithAddress
  publicKeys: PublicKeys
  /** The Vault's secret key: the account recomputes it, and never sends it. */
  secretKey: Fr
}

export async function cardVaultOf(
  artifact: ContractArtifact,
  keys: CardKeys,
  program: CardProgram,
): Promise<CardVault> {
  const { publicKeys } = await deriveKeys(keys.vaultSecretKey)
  const instance = await getContractInstanceFromInstantiationParams(artifact, {
    constructorArtifact: "constructor",
    constructorArgs: [
      AztecAddress.fromStringUnsafe(program.token),
      AztecAddress.fromStringUnsafe(program.cardConfig),
      AztecAddress.fromStringUnsafe(program.settlementAccount),
      program.rateCap,
      keys.recoveryHash,
      keys.authKeyHash,
      program.capsTxn,
      program.capsDay,
    ],
    salt: keys.vaultSalt,
    publicKeys,
    deployer: AztecAddress.ZERO,
  })
  return { keys, program, instance, publicKeys, secretKey: keys.vaultSecretKey }
}

/** What the app sends to the Vault Manager: the instance and the Vault's privacy keys. */
export interface SerializedVaultKeys {
  instance: string
  address: string
  nhk: string
  ivsk: string
  ovsk: string
  tsk: string
  msgPk: string
  fallbackPk: string
}

/**
 * The privacy keys read and nullify the Vault's notes. They cannot sign for the Vault, and the
 * Vault's code decides every move.
 */
export async function serializeVaultKeys(vault: CardVault): Promise<SerializedVaultKeys> {
  const k = await deriveKeys(vault.secretKey)
  return {
    instance: new SerializableContractInstance(vault.instance).toBuffer().toString("hex"),
    address: vault.instance.address.toString(),
    nhk: k.masterNullifierHidingSecretKey.toString(),
    ivsk: k.masterIncomingViewingSecretKey.toString(),
    ovsk: k.masterOutgoingViewingSecretKey.toString(),
    tsk: k.masterTaggingSecretKey.toString(),
    msgPk: k.masterMessageSigningPublicKey.toString(),
    fallbackPk: k.masterFallbackPublicKey.toString(),
  }
}

const MAX_LEAVES_PER_QUERY = 32

/** Whether each Vault's initialization nullifier is on the node: the Vault is deployed. */
export async function deployedVaults(
  node: Pick<AztecNode, "findLeavesIndexes">,
  vaults: readonly CardVault[],
): Promise<boolean[]> {
  const nullifiers = await Promise.all(
    vaults.map(({ instance }) =>
      computeSiloedPrivateInitializationNullifier(instance.address, instance.initializationHash),
    ),
  )
  const found: boolean[] = []
  for (let i = 0; i < nullifiers.length; i += MAX_LEAVES_PER_QUERY) {
    const batch = nullifiers.slice(i, i + MAX_LEAVES_PER_QUERY)
    const leaves = await node.findLeavesIndexes("latest", MerkleTreeId.NULLIFIER_TREE, batch)
    found.push(...leaves.map((leaf) => leaf?.data !== undefined))
  }
  return found
}

export interface FoundVault extends CardVault {
  deployed: boolean
}

/**
 * Every Vault index of the account under each known program, with whether it is deployed. One
 * batched node read, whatever the number of programs. The first undeployed index of a program is
 * where the next Vault goes.
 */
export async function findCardVaults(
  node: Pick<AztecNode, "findLeavesIndexes">,
  artifact: ContractArtifact,
  msk: Fr,
  programs: readonly CardProgram[],
): Promise<FoundVault[]> {
  const keys = await Promise.all(
    Array.from({ length: MAX_VAULT_INDEXES }, (_, i) => deriveCardKeys(msk, i)),
  )
  const vaults = await Promise.all(
    programs.flatMap((program) => keys.map((k) => cardVaultOf(artifact, k, program))),
  )
  const deployed = await deployedVaults(node, vaults)
  return vaults.map((vault, i) => ({ ...vault, deployed: deployed[i] ?? false }))
}
