/**
 * A link's escrow in this PXE, set up once per page. Every paylink read and claim needs the escrow
 * registered with its keys, its tag sender and its tag secret; the registration is idempotent but
 * not cheap (a tag secret clears the PXE's contract-sync cache), and a PXE refuses two registrations
 * of one contract at once. One shared promise per wallet and link covers both.
 */
import { MinedTxStatuses, type TxStatus } from "@aztec-labs/stdlib/tx"
import type { ContractArtifact } from "@aztec-labs/stdlib/abi"
import type { ContractInstanceWithAddress } from "@aztec-labs/stdlib/contract"
import type { ContractService } from "@obsidion/contracts"
import type { ObsidionWallet } from "../../../obsidion/ObsidionWallet.js"
import { linkChainInfo } from "../../claimFpc/claimSponsor.js"
import type { DepositMeta, PaylinkParams } from "../PaylinkService.js"
import { linkEscrow } from "./paylinkEscrow.js"
import { assertLinkChain } from "../link/paylinkInlineCodec.js"
import {
  registerEscrowTagSecret,
  registerPaylinkContractWithKeys,
  type PaylinkKeyMaterial,
} from "./paylinkKeys.js"
import {
  buildPaylinkNoteView,
  type PaylinkNoteView,
  type RawPaylinkNote,
} from "./paylinkNoteData.js"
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
const depositMetas = new WeakMap<object, Map<string, Promise<DepositMeta | undefined>>>()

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
 * against its receipt on each call: when a reorg takes it out of its block, the escrow's kept
 * note and memo are dropped with it. While no funding tx is found, they are dropped on each call,
 * so a note the PXE read before it saw the reorg is read again.
 */
export async function escrowDepositTx(
  wallet: ObsidionWallet,
  instance: Pick<ContractInstanceWithAddress, "address" | "initializationHash">,
): Promise<DepositTx> {
  const key = instance.address.toString()
  const forget = () => {
    scoped(noteReads, wallet).delete(key)
    scoped(depositMetas, wallet).delete(key)
  }
  const kept = scoped(deposits, wallet).get(key)
  const deposit = kept && (await kept)
  if (deposit) {
    const { status } = await wallet.node.getTxReceipt(deposit.txHash)
    if ((MinedTxStatuses as readonly TxStatus[]).includes(status)) return deposit
    // Overlapping callers share one drop, so none wipes what another started after it.
    if (scoped(deposits, wallet).get(key) === kept) {
      scoped(deposits, wallet).delete(key)
      forget()
    }
  }
  const found = await shared(deposits, wallet, key, () =>
    findEscrowDepositTx(wallet.node, instance),
  )
  if (!found) forget()
  return found
}

/**
 * The funding transfer's meta, remembered once read: it never changes. Undefined until the
 * transfer is visible, and read again until then.
 */
export function escrowDepositMeta(
  wallet: unknown,
  escrow: { toString(): string },
  read: () => Promise<DepositMeta | undefined>,
): Promise<DepositMeta | undefined> {
  return shared(depositMetas, wallet, escrow.toString(), read)
}

/**
 * One `sync_note` simulation per escrow: overlapping and later reads share its note, which never
 * changes while its funding tx stays in a block (`escrowDepositTx` drops it otherwise). The view is
 * built per call, so its window flags follow the clock.
 */
export async function sharedNoteRead(
  wallet: unknown,
  escrow: { toString(): string },
  read: () => Promise<RawPaylinkNote>,
): Promise<PaylinkNoteView> {
  return buildPaylinkNoteView(await shared(noteReads, wallet, escrow.toString(), read))
}
