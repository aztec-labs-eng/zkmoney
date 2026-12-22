import type { EthAddress } from "@aztec-labs/aztec.js/addresses"
import { Fr } from "@aztec-labs/aztec.js/fields"
import { poseidon2HashWithSeparator } from "@aztec-labs/foundation/crypto/poseidon"
import type { NotesFilter } from "@aztec-labs/pxe/client/lazy"
import { AztecAddress } from "@aztec-labs/stdlib/aztec-address"
import { getContractClassFromArtifact } from "@aztec-labs/stdlib/contract"
import { computeUniqueNoteHash, siloNoteHash } from "@aztec-labs/stdlib/hash"
import type { NoteDao } from "@aztec-labs/stdlib/note"
import { type ContractName, type ContractService, DEFAULT_CONTRACTS } from "@obsidion/contracts"
import { DOM_SEP__GOLDEN_TICKET } from "@obsidion/core/constants"
import { WalletError } from "@obsidion/core/errors"
import type { ObsidionWallet } from "../../obsidion/ObsidionWallet.js"
import type { PaylinkParams } from "./PaylinkService.js"
import { LINK_CLASS_REFUSAL } from "./link/paylinkInlineCodec.js"
import { unpackPaylinkData } from "./escrow/paylinkNoteData.js"
import { escrowSpentAt, PAYLINK_NOTE_STORAGE_SLOT } from "./escrow/paylinkEscrow.js"
import { registerEscrow } from "./claim/paylinkVoucher.js"

export { PAYLINK_NOTE_STORAGE_SLOT }

export class GoldenTicketWitnessError extends Error {
  readonly retryable = true
  constructor(message: string) {
    super(message)
    this.name = "GoldenTicketWitnessError"
  }
}

async function assertEscrowUnspent(deps: GoldenTicketDeps, escrow: AztecAddress): Promise<void> {
  const spentAt = await escrowSpentAt(deps.wallet.node, escrow)
  if (spentAt !== undefined)
    throw new WalletError("registration.ticketLinkSpent", `escrow spent in block ${spentAt}`)
}

export interface GoldenTicketDeps {
  wallet: ObsidionWallet
  contractService: ContractService
}

export interface GoldenTicketPublicInputs {
  root: Fr
  blockNumber: number
  threshold: bigint
  token: AztecAddress
  classIds: [Fr, Fr]
  owner: EthAddress
}

export interface GoldenTicketWitness {
  inputs: Record<string, unknown>
  publicInputs: GoldenTicketPublicInputs
  uniqueNoteHash: Fr
  nullifier: Fr
  amount: bigint
}

const hex = (f: { toString(): string }) => f.toString()

export async function paylinkClassIds(
  contractService: Pick<ContractService, "getArtifactForContract" | "getKnownClassIds">,
  paylinkType: string,
  escrow: { currentContractClassId: Fr },
): Promise<[Fr, Fr]> {
  const own = escrow.currentContractClassId
  const slot = async (name: ContractName) => {
    const current = (
      await getContractClassFromArtifact(await contractService.getArtifactForContract(name))
    ).id
    if (paylinkType !== name || own.equals(current)) return current
    if (!(await contractService.getKnownClassIds(name)).includes(own.toString())) {
      throw new Error(LINK_CLASS_REFUSAL)
    }
    return own
  }
  return [await slot(DEFAULT_CONTRACTS.paylinkDirect), await slot(DEFAULT_CONTRACTS.paylinkEmail)]
}

export function goldenTicketNullifier(uniqueNoteHash: Fr): Promise<Fr> {
  return poseidon2HashWithSeparator([uniqueNoteHash], DOM_SEP__GOLDEN_TICKET)
}

export function goldenTicketPublicInputVector(p: GoldenTicketPublicInputs, nullifier: Fr): Fr[] {
  return [
    p.root,
    new Fr(p.threshold),
    p.token.toField(),
    p.classIds[0],
    p.classIds[1],
    p.owner.toField(),
    nullifier,
  ]
}

async function readSettledPaylinkNote(
  wallet: Pick<ObsidionWallet, "getNotes">,
  escrow: AztecAddress,
): Promise<NoteDao | undefined> {
  const filter: NotesFilter = {
    contractAddress: escrow,
    scopes: [escrow],
    owner: escrow,
    storageSlot: new Fr(PAYLINK_NOTE_STORAGE_SLOT),
  }
  const notes: NoteDao[] = await wallet.getNotes(filter)
  return notes[0]
}

export interface PreparedGoldenTicketWitness {
  inputs: Record<string, unknown>
  root: Fr
  blockNumber: number
  token: AztecAddress
  classIds: [Fr, Fr]
  uniqueNoteHash: Fr
  nullifier: Fr
  amount: bigint
}

export async function prepareGoldenTicketWitness(
  deps: GoldenTicketDeps,
  params: PaylinkParams,
  opts: { blockNumber?: number } = {},
): Promise<PreparedGoldenTicketWitness> {
  const { instance, keys } = await registerEscrow(deps, params)
  const classIds = await paylinkClassIds(deps.contractService, params.paylinkType, instance)
  const escrow = instance.address
  const dao = await readSettledPaylinkNote(deps.wallet, escrow)
  if (!dao) {
    throw new GoldenTicketWitnessError(
      "The link's note is not in this wallet's view of the chain yet. Try again after the next block.",
    )
  }

  const node = deps.wallet.node
  const blockNumber = opts.blockNumber ?? Number(await node.getBlockNumber())
  const header = (await node.getBlockData(blockNumber as never))?.header
  if (!header) {
    throw new GoldenTicketWitnessError(
      `Block ${blockNumber} is not available from the node. Try again after the next block.`,
    )
  }
  const root = header.state.partial.noteHashTree.root

  const uniqueNoteHash = await computeUniqueNoteHash(
    dao.noteNonce,
    await siloNoteHash(escrow, dao.noteHash),
  )
  const witness = await node.getNoteHashMembershipWitness(blockNumber as never, uniqueNoteHash)
  if (!witness) {
    throw new GoldenTicketWitnessError(
      `The link's note is not under block ${blockNumber}. Try again after the next block.`,
    )
  }

  const token = AztecAddress.fromFieldUnsafe(dao.note.items[6]!)
  const pk = keys.publicKeys
  const inputs: Record<string, unknown> = {
    root: hex(root),
    token: { inner: hex(token.toField()) },
    class_ids: classIds.map(hex),
    note: paylinkNoteInput(dao),
    randomness: hex(dao.randomness),
    note_nonce: hex(dao.noteNonce),
    witness: {
      leaf_index: `0x${witness.leafIndex.toString(16)}`,
      sibling_path: witness.siblingPath.map(hex),
    },
    public_keys: {
      npk_m_hash: hex(pk.npkMHash),
      ivpk_m: {
        inner: { x: hex(pk.ivpkM.x), y: hex(pk.ivpkM.y), is_infinite: pk.ivpkM.isInfinite },
      },
      ovpk_m_hash: hex(pk.ovpkMHash),
      tpk_m_hash: hex(pk.tpkMHash),
      mspk_m_hash: hex(pk.mspkMHash),
      fbpk_m_hash: hex(pk.fbpkMHash),
    },
    class_id: hex(instance.currentContractClassId),
  }
  await assertEscrowUnspent(deps, escrow)
  return {
    inputs,
    root,
    blockNumber,
    token,
    classIds,
    uniqueNoteHash,
    nullifier: await goldenTicketNullifier(uniqueNoteHash),
    amount: unpackPaylinkData(dao.note.items[2]!).amount,
  }
}

export async function assertGoldenTicketNoteSettled(
  deps: GoldenTicketDeps,
  params: PaylinkParams,
  prepared: Pick<PreparedGoldenTicketWitness, "uniqueNoteHash">,
): Promise<void> {
  const { instance } = await registerEscrow(deps, params)
  const dao = await readSettledPaylinkNote(deps.wallet, instance.address)
  const unique =
    dao &&
    (await computeUniqueNoteHash(dao.noteNonce, await siloNoteHash(instance.address, dao.noteHash)))
  if (!unique?.equals(prepared.uniqueNoteHash)) {
    throw new GoldenTicketWitnessError(
      "The link's note is no longer in this wallet's view of the chain.",
    )
  }
  await assertEscrowUnspent(deps, instance.address)
}

export async function assertGoldenTicketLinkUnspent(
  deps: GoldenTicketDeps,
  params: PaylinkParams,
): Promise<void> {
  const { instance } = await registerEscrow(deps, params)
  await assertEscrowUnspent(deps, instance.address)
}

export function finishGoldenTicketWitness(
  prepared: PreparedGoldenTicketWitness,
  opts: { threshold: bigint; owner: EthAddress },
): GoldenTicketWitness {
  const { inputs, root, blockNumber, token, classIds, uniqueNoteHash, nullifier, amount } = prepared
  return {
    inputs: {
      ...inputs,
      threshold: `0x${opts.threshold.toString(16)}`,
      owner: hex(opts.owner.toField()),
    },
    publicInputs: {
      root,
      blockNumber,
      threshold: opts.threshold,
      token,
      classIds,
      owner: opts.owner,
    },
    uniqueNoteHash,
    nullifier,
    amount,
  }
}

export async function buildGoldenTicketWitness(
  deps: GoldenTicketDeps,
  params: PaylinkParams,
  opts: { threshold: bigint; owner: EthAddress; blockNumber?: number },
): Promise<GoldenTicketWitness> {
  return finishGoldenTicketWitness(await prepareGoldenTicketWitness(deps, params, opts), opts)
}

function paylinkNoteInput(dao: NoteDao) {
  const items = dao.note.items
  if (items.length !== 7) throw new Error(`paylink note packs 7 fields, got ${items.length}`)
  return {
    hash: hex(items[0]!),
    sender_hash: hex(items[1]!),
    data: hex(items[2]!),
    refundable_until: hex(items[3]!),
    oidc_key_registry: { inner: hex(items[4]!) },
    vkey_hash: hex(items[5]!),
    token_address: { inner: hex(items[6]!) },
  }
}
