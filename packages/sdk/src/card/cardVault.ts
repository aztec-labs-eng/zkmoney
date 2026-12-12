/**
 * One card Vault, as the wallet finds it: its keys, its constructor arguments and its address, all a function of the
 * master secret, the index and the Card System's public settings (design §2.1, SFR 23). Reads of its private notes
 * live here too. The transactions live in `CardVaultService`.
 */
import {
  loadContractArtifact,
  type ContractArtifact,
  type NoirCompiledContract,
} from "@aztec-labs/aztec.js/abi"
import { Fr } from "@aztec-labs/aztec.js/fields"
import type { NotesFilter } from "@aztec-labs/pxe/client/lazy"
import { AztecAddress } from "@aztec-labs/stdlib/aztec-address"
import {
  CompleteAddress,
  computePartialAddress,
  getContractInstanceFromInstantiationParams,
  SerializableContractInstance,
  type ContractInstanceWithAddress,
} from "@aztec-labs/stdlib/contract"
import {
  deriveKeys,
  deriveMasterNullifierHidingSecretKey,
  type PublicKeys,
} from "@aztec-labs/stdlib/keys"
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

/** `NEVER` in `main.nr`: an `until`, `active_until` or `exit_at` that is not set. Times are Unix seconds. */
export const CARD_NEVER = 0xffffffffffffffffn

/** The `ControlNote`: who controls the Vault and who co-signs, each with its next value and time. */
export interface CardVaultControl {
  controller: AztecAddress
  controllerNext: AztecAddress
  controllerAt: bigint
  /** Hash of the Co-signer's public key. */
  cosigner: Fr
  cosignerNext: Fr
  cosignerAt: bigint
}

/** The `PurseNote`: card credit and the independent exit. */
export interface CardVaultPurse {
  /** Card credit, in token base units. */
  credit: bigint
  exitAmount: bigint
  exitAt: bigint
}

/** One `CapsNote`: the caps of one period. A change ends the open period and opens the next at its time. */
export interface CardVaultCapsPeriod {
  txnCap: bigint
  dayCap: bigint
  from: bigint
  until: bigint
}

export interface CardVaultCardNote {
  cardHash: Fr
  activeFrom: bigint
  activeUntil: bigint
}

export interface CardVaultTxnNote {
  txnHash: Fr
  seq: bigint
  authTime: bigint
  debitTotal: bigint
  creditTotal: bigint
  clawback: bigint
  settled: bigint
  dayCounted: bigint
}

export interface CardVaultState {
  /** False until the Vault's constructor notes are on chain and synced here. */
  deployed: boolean
  /** False until `claim` put the first controller on chain. A deployed Vault with no controller waits for it. */
  claimed: boolean
  control?: CardVaultControl
  purse?: CardVaultPurse
  caps: CardVaultCapsPeriod[]
  cards: CardVaultCardNote[]
  txns: CardVaultTxnNote[]
}

const field = (items: Fr[], i: number): Fr => {
  const v = items[i]
  if (!v) throw new Error(`card Vault note has no field ${i}`)
  return v
}
const big = (items: Fr[], i: number): bigint => field(items, i).toBigInt()
const addr = (items: Fr[], i: number): AztecAddress => new AztecAddress(field(items, i))

/** The packed fields of a `ControlNote`, in struct order. */
export function decodeControlNote(items: Fr[]): CardVaultControl {
  return {
    controller: addr(items, 0),
    controllerNext: addr(items, 1),
    controllerAt: big(items, 2),
    cosigner: field(items, 3),
    cosignerNext: field(items, 4),
    cosignerAt: big(items, 5),
  }
}

export function decodePurseNote(items: Fr[]): CardVaultPurse {
  return { credit: big(items, 0), exitAmount: big(items, 1), exitAt: big(items, 2) }
}

export function decodeCapsNote(items: Fr[]): CardVaultCapsPeriod {
  return { txnCap: big(items, 0), dayCap: big(items, 1), from: big(items, 2), until: big(items, 3) }
}

export function decodeCardNote(items: Fr[]): CardVaultCardNote {
  return { cardHash: field(items, 0), activeFrom: big(items, 1), activeUntil: big(items, 2) }
}

export function decodeTxnNote(items: Fr[]): CardVaultTxnNote {
  return {
    txnHash: field(items, 0),
    seq: big(items, 1),
    authTime: big(items, 2),
    debitTotal: big(items, 3),
    creditTotal: big(items, 4),
    clawback: big(items, 5),
    settled: big(items, 6),
    dayCounted: big(items, 7),
  }
}

/** Who controls the Vault and who co-signs at `now`: a next value applies once its time has passed. */
export function controlAt(c: CardVaultControl, now: bigint) {
  return {
    controller: now >= c.controllerAt ? c.controllerNext : c.controller,
    cosigner: now >= c.cosignerAt ? c.cosignerNext : c.cosigner,
  }
}

/** The caps period in force at `now`, and the period that waits for its time, if a change is pending. */
export function capsPeriodsAt(periods: readonly CardVaultCapsPeriod[], now: bigint) {
  return {
    inForce: periods.find((p) => p.from <= now && now < p.until),
    pending: periods
      .filter((p) => p.from > now)
      .sort((a, b) => (a.from < b.from ? -1 : 1))
      .at(0),
  }
}

/**
 * Reads the Vault's active notes through the PXE: the one note-preimage read it exposes. The Vault's keys must be
 * registered (`CardVaultService.register`). The layouts are `notes.nr`'s `Packable` order.
 */
export async function readCardVaultState(
  wallet: ObsidionWallet,
  vault: CardVault,
  artifact: ContractArtifact,
): Promise<CardVaultState> {
  const read = async (state: string): Promise<Fr[][]> => {
    const slot = artifact.storageLayout[state]?.slot
    if (!slot) throw new Error(`the Vault artifact has no storage ${state}`)
    const filter: NotesFilter = {
      contractAddress: vault.address,
      owner: vault.address,
      storageSlot: slot,
      status: NoteStatus.ACTIVE,
      scopes: [vault.address],
    }
    const notes: NoteDao[] = await wallet.getNotes(filter)
    return notes.map((n) => n.note.items)
  }
  const [control, purse, caps, cards, txns] = await Promise.all([
    read("control"),
    read("purse"),
    read("caps"),
    read("cards"),
    read("txns"),
  ])
  const first = control[0]
  return {
    deployed: caps.length > 0,
    claimed: first !== undefined,
    control: first ? decodeControlNote(first) : undefined,
    purse: purse[0] ? decodePurseNote(purse[0]) : undefined,
    caps: caps.map(decodeCapsNote),
    cards: cards.map(decodeCardNote),
    txns: txns.map(decodeTxnNote),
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
      throw new Error(
        "[cardVaultSpendMetadataResolver] the Vault note has no creation tx: it is not settled",
      )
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

/** The 128-byte privacy-key blob the Vault Manager takes: nsk, ivsk, ovsk, tsk, 32 bytes each (`packKeys` of vault-l2). */
export async function packVaultKeys(vault: Pick<CardVault, "secretKey">): Promise<Uint8Array> {
  const keys = await deriveKeys(vault.secretKey)
  return Buffer.concat([
    keys.masterNullifierHidingSecretKey.toBuffer(),
    keys.masterIncomingViewingSecretKey.toBuffer(),
    keys.masterOutgoingViewingSecretKey.toBuffer(),
    keys.masterTaggingSecretKey.toBuffer(),
  ])
}

/**
 * The plaintext `instance` field of a Vault registration: the contract instance and the two public keys that the
 * privacy keys do not hold (`instanceField` of vault-l2). It holds no secret.
 */
export async function vaultInstanceField(
  vault: Pick<CardVault, "secretKey" | "instance">,
): Promise<string> {
  const keys = await deriveKeys(vault.secretKey)
  return JSON.stringify({
    instance: new SerializableContractInstance(vault.instance).toBuffer().toString("hex"),
    address: vault.instance.address.toString(),
    mspk: keys.masterMessageSigningPublicKey.toString(),
    fbpk: keys.masterFallbackPublicKey.toString(),
  })
}
