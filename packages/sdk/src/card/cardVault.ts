/**
 * One card Vault, as the wallet finds it: its keys, its constructor arguments and its address, all a function of the
 * master secret, the index and the Card System's public settings (design §2.1, SFR 23). Reads of its private notes
 * live here too. The transactions live in `CardVaultService`.
 */
import { loadContractArtifact, type ContractArtifact, type NoirCompiledContract } from "@aztec-labs/aztec.js/abi"
import { Fr } from "@aztec-labs/aztec.js/fields"
import type { NotesFilter } from "@aztec-labs/pxe/client/lazy"
import { AztecAddress } from "@aztec-labs/stdlib/aztec-address"
import {
  CompleteAddress,
  computePartialAddress,
  getContractInstanceFromInstantiationParams,
  type ContractInstanceWithAddress,
} from "@aztec-labs/stdlib/contract"
import { deriveKeys, deriveMasterNullifierHidingSecretKey, type PublicKeys } from "@aztec-labs/stdlib/keys"
import { NoteStatus, type NoteDao } from "@aztec-labs/stdlib/note"
import { TxHash } from "@aztec-labs/stdlib/tx"
import type { SpendMetadataResolver } from "@oxide/oxide-client/token_operations_collector.js"
import type { ObsidionWallet } from "../obsidion/ObsidionWallet.js"
import {
  deriveRecoverySecretKey,
  deriveVaultNullifierSalt,
  deriveVaultSalt,
  deriveVaultSecretKey,
  k1KeyHash,
  k1PublicKey,
  type K1PublicKey,
} from "./cardCrypto.js"

/** The public settings every Vault of a deployment shares. The constructor takes them. */
export interface CardVaultConfig {
  /** The compiled Vault (`contracts/target/vault-Vault.json` of the card repo), loaded. */
  artifact: ContractArtifact
  token: AztecAddress
  /** The settlement account: the Batcher. */
  settlement: AztecAddress
  signerRegistry: AztecAddress
  /** `poseidon2([DOMAIN_KEY, ...])` of the Co-signer's public key. */
  cosignerKeyHash: Fr
  /** The Signer image the Vault trusts at first. */
  signerImage: Fr
  /** The starting caps, in token base units. */
  caps: { txn: bigint; day: bigint }
}

/** Loads the compiled Vault JSON the card repo builds. */
export function loadCardVaultArtifact(compiled: unknown): ContractArtifact {
  return loadContractArtifact(compiled as NoirCompiledContract)
}

/** A Vault that this wallet derived. Nothing here is on chain yet. */
export interface CardVault {
  index: number
  address: AztecAddress
  instance: ContractInstanceWithAddress
  /** The constructor arguments the instance (and so the address) binds. */
  constructorArgs: unknown[]
  /** The Vault's secret key: its privacy keys derive from it. The Vault Manager gets them encrypted. */
  secretKey: Fr
  publicKeys: PublicKeys
  /** The recovery key, shared by all Vaults of the account. */
  recovery: { secretKey: bigint; publicKey: K1PublicKey; keyHash: Fr }
}

/** The constructor arguments of a Vault, in the order of `constructor` in `main.nr`. */
export function cardVaultConstructorArgs(
  config: CardVaultConfig,
  recoveryKeyHash: Fr,
  nullifierSalt: Fr,
): unknown[] {
  return [
    config.token,
    config.settlement,
    config.signerRegistry,
    recoveryKeyHash,
    nullifierSalt,
    config.cosignerKeyHash,
    config.signerImage,
    config.caps.txn,
    config.caps.day,
  ]
}

/** The Vault at `index` for this master secret. The deployer is zero, so the account's address plays no part. */
export async function deriveCardVault(
  msk: Fr,
  index: number,
  config: CardVaultConfig,
): Promise<CardVault> {
  const [secretKey, salt, nullifierSalt, recoverySecret] = await Promise.all([
    deriveVaultSecretKey(msk, index),
    deriveVaultSalt(msk, index),
    deriveVaultNullifierSalt(msk, index),
    deriveRecoverySecretKey(msk),
  ])
  const publicKey = k1PublicKey(recoverySecret)
  const keyHash = await k1KeyHash(publicKey)
  const { publicKeys } = await deriveKeys(secretKey)
  const constructorArgs = cardVaultConstructorArgs(config, keyHash, nullifierSalt)
  const instance = await getContractInstanceFromInstantiationParams(config.artifact, {
    constructorArtifact: "constructor",
    constructorArgs,
    salt,
    publicKeys,
  })
  return {
    index,
    address: instance.address,
    instance,
    constructorArgs,
    secretKey,
    publicKeys,
    recovery: { secretKey: recoverySecret, publicKey, keyHash },
  }
}

/** What the Vault's `Settings` note holds now (`notes.nr`). Times are Unix seconds. */
export interface CardVaultSettings {
  controller: AztecAddress
  controllerNext: AztecAddress
  controllerAt: bigint
  image: Fr
  imageNext: Fr
  imageAt: bigint
  cosigner: Fr
  cosignerNext: Fr
  cosignerAt: bigint
  txnCap: bigint
  dayCap: bigint
  txnCapNext: bigint
  dayCapNext: bigint
  capsAt: bigint
  /** Card credit, in token base units. */
  credit: bigint
  exitAmount: bigint
  exitAt: bigint
}

export interface CardVaultCardNote {
  cardHash: Fr
  activeFrom: bigint
  activeUntil: bigint
}

export interface CardVaultTxnNote {
  txnHash: Fr
  cardHash: Fr
  seq: bigint
  authTime: bigint
  debitTotal: bigint
  creditTotal: bigint
  clawback: bigint
  settled: bigint
}

export interface CardVaultDayNote {
  day: bigint
  spent: bigint
}

export interface CardVaultState {
  /** False until the Vault's constructor note is on chain and synced here. */
  deployed: boolean
  settings?: CardVaultSettings
  cards: CardVaultCardNote[]
  txns: CardVaultTxnNote[]
  days: CardVaultDayNote[]
}

/** `NEVER` in `main.nr`: an `active_until` that has not been set. */
export const CARD_NEVER = 0xffffffffffffffffn

const field = (items: Fr[], i: number): Fr => {
  const v = items[i]
  if (!v) throw new Error(`card Vault note has no field ${i}`)
  return v
}
const big = (items: Fr[], i: number): bigint => field(items, i).toBigInt()
const addr = (items: Fr[], i: number): AztecAddress => new AztecAddress(field(items, i))

/** The packed fields of a `Settings` note, in struct order. */
export function decodeSettings(items: Fr[]): CardVaultSettings {
  return {
    controller: addr(items, 0),
    controllerNext: addr(items, 1),
    controllerAt: big(items, 2),
    image: field(items, 3),
    imageNext: field(items, 4),
    imageAt: big(items, 5),
    cosigner: field(items, 6),
    cosignerNext: field(items, 7),
    cosignerAt: big(items, 8),
    txnCap: big(items, 9),
    dayCap: big(items, 10),
    txnCapNext: big(items, 11),
    dayCapNext: big(items, 12),
    capsAt: big(items, 13),
    credit: big(items, 14),
    exitAmount: big(items, 15),
    exitAt: big(items, 16),
  }
}

export function decodeCardNote(items: Fr[]): CardVaultCardNote {
  return { cardHash: field(items, 0), activeFrom: big(items, 1), activeUntil: big(items, 2) }
}

export function decodeTxnNote(items: Fr[]): CardVaultTxnNote {
  return {
    txnHash: field(items, 0),
    cardHash: field(items, 1),
    seq: big(items, 2),
    authTime: big(items, 3),
    debitTotal: big(items, 4),
    creditTotal: big(items, 5),
    clawback: big(items, 6),
    settled: big(items, 7),
  }
}

export function decodeDayNote(items: Fr[]): CardVaultDayNote {
  return { day: big(items, 0), spent: big(items, 1) }
}

/** The settings in force at `now`: a delayed value applies once its time has passed. */
export function settingsAt(s: CardVaultSettings, now: bigint) {
  return {
    controller: now >= s.controllerAt ? s.controllerNext : s.controller,
    cosigner: now >= s.cosignerAt ? s.cosignerNext : s.cosigner,
    image: now >= s.imageAt ? s.imageNext : s.image,
    txnCap: now >= s.capsAt ? s.txnCapNext : s.txnCap,
    dayCap: now >= s.capsAt ? s.dayCapNext : s.dayCap,
  }
}

/**
 * Reads the Vault's active notes through the PXE: the one note-preimage read it exposes. The Vault's
 * keys must be registered (`CardVaultService.register`). The layouts are `notes.nr`'s `Packable` order.
 */
export async function readCardVaultState(
  wallet: ObsidionWallet,
  vault: CardVault,
  artifact: ContractArtifact,
): Promise<CardVaultState> {
  const read = async (state: string): Promise<NoteDao[]> => {
    const slot = artifact.storageLayout[state]?.slot
    if (!slot) throw new Error(`the Vault artifact has no storage ${state}`)
    const filter: NotesFilter = {
      contractAddress: vault.address,
      owner: vault.address,
      storageSlot: slot,
      status: NoteStatus.ACTIVE,
      scopes: [vault.address],
    }
    return wallet.getNotes(filter)
  }
  const [settings, cards, txns, days] = await Promise.all([
    read("settings"),
    read("cards"),
    read("txns"),
    read("days"),
  ])
  const first = settings[0]
  return {
    deployed: first !== undefined,
    settings: first ? decodeSettings(first.note.items) : undefined,
    cards: cards.map((n) => decodeCardNote(n.note.items)),
    txns: txns.map((n) => decodeTxnNote(n.note.items)),
    days: days.map((n) => decodeDayNote(n.note.items)),
  }
}

/**
 * The spend metadata the TEE needs to nullify a note the Vault owns, as the paylink escrow's resolver does
 * for an escrow: the Vault's complete address and the nullifier-hiding key derived from its secret.
 */
export function makeCardVaultSpendMetadataResolver(vault: CardVault): SpendMetadataResolver {
  return async (nullified) => {
    if (!nullified.owner.equals(vault.address)) {
      throw new Error(
        `[cardVaultSpendMetadataResolver] unexpected nullification owner ${nullified.owner.toString()}; only the Vault ${vault.address.toString()} spends here`,
      )
    }
    if (nullified.creationTxHash.equals(TxHash.zero())) {
      throw new Error("[cardVaultSpendMetadataResolver] the Vault note has no creation tx: it is not settled")
    }
    const ownerAddressPreimage = await CompleteAddress.create(
      vault.address,
      vault.publicKeys,
      await computePartialAddress(vault.instance),
    )
    return {
      creationTxHash: nullified.creationTxHash,
      ownerAddressPreimage,
      masterNullifierHidingKey: deriveMasterNullifierHidingSecretKey(vault.secretKey),
    }
  }
}

