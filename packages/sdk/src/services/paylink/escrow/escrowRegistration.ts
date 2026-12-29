/**
 * A link's escrow in this PXE, set up once per page. Every paylink read and claim needs the escrow
 * registered with its keys, its tag sender and its tag secret; the registration is idempotent but
 * not cheap (a tag secret clears the PXE's contract-sync cache), and a PXE refuses two registrations
 * of one contract at once. One shared promise per wallet and link covers both.
 */
import { NO_FROM } from "@aztec-labs/aztec.js/account"
import { Contract, type ContractBase } from "@aztec-labs/aztec.js/contracts"
import type { ContractArtifact } from "@aztec-labs/stdlib/abi"
import { AztecAddress } from "@aztec-labs/stdlib/aztec-address"
import type { ContractInstanceWithAddress } from "@aztec-labs/stdlib/contract"
import { MinedTxStatuses, type TxHash, type TxStatus } from "@aztec-labs/stdlib/tx"
import {
  type ContractService,
  DEFAULT_CONTRACTS,
  ensureContractRegisteredInPXE,
  OxideTokenContract,
  type Transfer as TransferEvent,
} from "@obsidion/contracts"
import type { ObsidionWallet } from "../../../obsidion/ObsidionWallet.js"
import { linkChainInfo } from "../../claimFpc/claimSponsor.js"
import { decodeTransferMeta, fieldLikeToFr } from "../../token/transferMeta.js"
import type { DepositMeta, PaylinkParams } from "../PaylinkService.js"
import { linkEscrow } from "./paylinkEscrow.js"
import { assertLinkChain } from "../link/paylinkInlineCodec.js"
import {
  registerEscrowTagSecret,
  registerPaylinkContractWithKeys,
  type PaylinkKeyMaterial,
} from "./paylinkKeys.js"
import { assertPaylinkTerms, type RawPaylinkNote } from "./paylinkNoteData.js"
import { findEscrowDepositTx } from "./paylinkRecovery.js"

export interface RegisteredEscrow {
  instance: ContractInstanceWithAddress
  keys: PaylinkKeyMaterial
  artifact: ContractArtifact
}

type EscrowDeps = { wallet: ObsidionWallet; contractService: ContractService }

const registrations = new WeakMap<object, Map<string, Promise<RegisteredEscrow>>>()
type DepositTx = Awaited<ReturnType<typeof findEscrowDepositTx>>

const deposits = new WeakMap<object, Map<string, Promise<DepositTx>>>()
const noteReads = new WeakMap<object, Map<string, Promise<RawPaylinkNote>>>()

/** The wallet's own entries; a wallet that is not an object keeps none. */
function scoped<V>(store: WeakMap<object, Map<string, V>>, wallet: unknown): Map<string, V> {
  if (typeof wallet !== "object" || wallet === null) return new Map()
  let byKey = store.get(wallet)
  if (!byKey) store.set(wallet, (byKey = new Map()))
  return byKey
}

/**
 * The wallet's promise under `key`, started once and shared. One that fails or finds nothing
 * (`undefined`) is started again next call.
 */
function shared<V>(
  store: WeakMap<object, Map<string, Promise<V>>>,
  wallet: unknown,
  key: string,
  start: () => Promise<V>,
): Promise<V> {
  const byKey = scoped(store, wallet)
  const known = byKey.get(key)
  if (known) return known
  const pending = start()
  byKey.set(key, pending)
  const drop = () => {
    if (byKey.get(key) === pending) byKey.delete(key)
  }
  pending.then((found) => found === undefined && drop(), drop)
  return pending
}

function linkKey(params: PaylinkParams): string {
  return [
    params.paylinkType,
    params.classId,
    params.secret,
    params.fallbackKeyHash,
    params.chainId,
    params.rollupVersion,
    params.escrowTagSecret ?? "",
  ]
    .map(String)
    .join("|")
}

async function register(deps: EscrowDeps, params: PaylinkParams): Promise<RegisteredEscrow> {
  const { artifact, keys, instance } = await linkEscrow(deps.contractService, params)
  assertLinkChain(params, await linkChainInfo(deps.wallet))
  await registerPaylinkContractWithKeys({
    wallet: deps.wallet,
    instance,
    artifact,
    keyMaterial: keys,
  })
  // The escrow tags its own notes, the voucher and the PaylinkNote included, so it is its own
  // sender here. PXE skips it when the escrow is already a local account.
  await deps.wallet.registerSender(instance.address)
  // Old links only: the escrow note is tagged from a creator this PXE does not know.
  if (params.escrowTagSecret) {
    await registerEscrowTagSecret({
      wallet: deps.wallet,
      escrow: instance.address,
      secret: params.escrowTagSecret,
    })
  }
  return { instance, keys, artifact }
}

/**
 * Rebuild the escrow from the link and give this PXE its keys, its tag and its sender: once per
 * wallet and link, shared by concurrent callers. A failed registration is tried again next call.
 */
export function registerEscrow(deps: EscrowDeps, params: PaylinkParams): Promise<RegisteredEscrow> {
  return shared(registrations, deps.wallet, linkKey(params), () => register(deps, params))
}

/**
 * The escrow's funding tx, remembered once found. Undefined until mined. A remembered tx is checked
 * against its receipt on each call, and found again when a reorg takes it out of its block.
 */
export async function escrowDepositTx(
  wallet: ObsidionWallet,
  instance: Pick<ContractInstanceWithAddress, "address" | "initializationHash">,
): Promise<DepositTx> {
  const key = instance.address.toString()
  const kept = scoped(deposits, wallet).get(key)
  const deposit = kept && (await kept)
  if (deposit) {
    const { status } = await wallet.node.getTxReceipt(deposit.txHash)
    if ((MinedTxStatuses as readonly TxStatus[]).includes(status)) return deposit
    // Overlapping callers share one drop, so none wipes what another started after it.
    if (scoped(deposits, wallet).get(key) === kept) scoped(deposits, wallet).delete(key)
  }
  return shared(deposits, wallet, key, () => findEscrowDepositTx(wallet.node, instance))
}

/** One `sync_note` simulation per escrow at a time: overlapping reads share it. */
export function sharedNoteRead(
  wallet: unknown,
  escrow: { toString(): string },
  read: () => Promise<RawPaylinkNote>,
): Promise<RawPaylinkNote> {
  const byKey = scoped(noteReads, wallet)
  const key = escrow.toString()
  const inFlight = byKey.get(key)
  if (inFlight) return inFlight
  const pending = read().finally(() => {
    if (byKey.get(key) === pending) byKey.delete(key)
  })
  byKey.set(key, pending)
  return pending
}

/**
 * The escrow's note, `known` or read through its `sync_note()` utility, refused when it is not the
 * one the link was made for. Visitors have no account: a `from` of ZERO reads with no scope of its
 * own.
 */
export async function readEscrowNote(
  wallet: ObsidionWallet,
  escrow: ContractBase,
  link: Pick<PaylinkParams, "terms">,
  from: AztecAddress = AztecAddress.ZERO,
  known?: RawPaylinkNote,
): Promise<RawPaylinkNote> {
  if (!escrow.methods.sync_note)
    throw new Error(`Contract ${escrow.address.toString()} does not expose sync_note()`)
  const note =
    known ??
    (await sharedNoteRead(wallet, escrow.address, async () => {
      const sim = await escrow.methods.sync_note!().simulate({
        from: from.equals(AztecAddress.ZERO) ? NO_FROM : from,
        additionalScopes: [escrow.address],
      })
      return sim.result as RawPaylinkNote
    }))
  await assertPaylinkTerms(link, note)
  return note
}

/**
 * The funding transfer's `Transfer` event, addressed to the escrow and decrypted with the link's
 * keys, read off `token`. The PXE decrypts a token's events only once it holds that token and its
 * immutables, so both are registered first. The deposit tx, when known, narrows the read. Undefined
 * until the event is visible.
 */
export async function readEscrowDepositMeta(
  deps: EscrowDeps,
  escrow: AztecAddress,
  txHash: TxHash | undefined,
  token: AztecAddress,
): Promise<DepositMeta | undefined> {
  const artifact = await deps.contractService.getArtifactForContract(
    DEFAULT_CONTRACTS.oxideToken,
    token,
  )
  await ensureContractRegisteredInPXE(deps.wallet.pxe, deps.wallet.node, token, () =>
    Promise.resolve(artifact),
  )
  await deps.wallet.ensureTokenImmutablesStored(deps.contractService, token)
  const events = await deps.wallet.getPrivateEvents<TransferEvent>(
    OxideTokenContract.events.Transfer,
    { ...(txHash ? { txHash } : {}), contractAddress: token, scopes: [escrow] },
  )
  const hit = events.find(({ event }) => event.to.toString() === escrow.toString())
  if (!hit) return undefined
  const meta = hit.event.meta.map(fieldLikeToFr)
  return { from: hit.event.from.toString(), meta, ...decodeTransferMeta(meta) }
}

/** What a link's escrow holds while its funding tx stays in a block: its note, and the transfer's meta once visible. */
export interface EscrowRead {
  note: RawPaylinkNote
  /** Undefined until the funding transfer is visible to this PXE. */
  deposit?: DepositMeta
  /** The funding tx the read was made under. Undefined while none is found. */
  fundingTx?: string
}

/**
 * What of `held` a read again can keep: all of it while its funding tx is the one still mined,
 * nothing once a reorg takes that tx out of its block or none is found. A PXE whose anchor lags the
 * reorg can still serve the old note, so an unfunded escrow is read afresh each time.
 */
export function keptEscrowRead(
  held: EscrowRead | undefined,
  funding: TxHash | undefined,
): EscrowRead | undefined {
  return funding && held?.fundingTx === funding.toString() ? held : undefined
}

/**
 * A link's escrow note, read in a lease. The deposit may be newer than this wallet's anchor, and the
 * note sits in it: the lease is then fresh, and its advance waits for any open lease. The shared
 * read starts inside the lease, as in the voucher's read.
 */
async function readFundedNote(
  deps: EscrowDeps,
  escrow: ContractBase,
  params: PaylinkParams,
  funding: TxHash | undefined,
): Promise<RawPaylinkNote> {
  const fresh = funding !== undefined && (await deps.wallet.pastAnchor(funding))
  const { value } = await deps.wallet.atAnchor(
    () => readEscrowNote(deps.wallet, escrow, params, AztecAddress.ZERO),
    { fresh },
  )
  return value
}

/**
 * A link's escrow note and funding meta, read with no account. What `held` read under the same
 * mined funding tx is kept, so a read again reads only what it lacks. The meta read is fail-open: a
 * note without its transfer still reads.
 */
export async function readPaylinkEscrow(
  deps: EscrowDeps,
  params: PaylinkParams,
  held?: EscrowRead,
): Promise<EscrowRead> {
  const { instance, artifact } = await registerEscrow(deps, params)
  const funding = await escrowDepositTx(deps.wallet, instance)
  const fundingTx = funding?.txHash.toString()
  const kept = keptEscrowRead(held, funding?.txHash)
  if (kept?.deposit) return kept
  const escrow = Contract.at(instance.address, artifact, deps.wallet)
  const note = kept?.note
    ? await readEscrowNote(deps.wallet, escrow, params, AztecAddress.ZERO, kept.note)
    : await readFundedNote(deps, escrow, params, funding?.txHash)
  const deposit = await readEscrowDepositMeta(
    deps,
    instance.address,
    funding?.txHash,
    note.token_address,
  ).catch(() => undefined)
  return { note, deposit, ...(fundingTx ? { fundingTx } : {}) }
}
