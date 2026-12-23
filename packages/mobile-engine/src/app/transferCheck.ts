/**
 * Exports the native transfer-check bundle (`packages/mobile/transfer-check`) to the mobile host
 * after each PXE sync. It holds the PXE's own tagging secrets, recorded as it syncs, each with the
 * index of the sender's next payment. The background transfer-check job scans the next 20 tags of
 * each and moves the index past each one it finds.
 *
 * The bundle also holds the bell's transfer copy and each contact's tag by address, so the job's
 * notification reads as the bell's does. A contact's tag is one the transfer scanner checked in the
 * registry before it saved the contact. The zero address, a mint, is the faucet.
 *
 * For the L1 checks it holds the account's deposit addresses, by the commitment the portal's
 * `Deposit` names, and each withdrawal still to be released, with the words the bell shows once it
 * is. A Savings move is a withdrawal here, as its burn's release is in the bell.
 *
 * For the requests it holds each contact's name, tag and next message, from where the request scan
 * got to, so the job starts at the first message the scan has not read. It also holds each open split
 * share, with the words the bell shows once its payer reports that they paid another way.
 */

import { BlockNumber } from "@aztec-labs/foundation/branded-types"
import { chunk } from "@aztec-labs/foundation/collection"
import { AztecAddress } from "@aztec-labs/stdlib/aztec-address"
import { MAX_RPC_LEN } from "@aztec-labs/stdlib/interfaces/api-limit"
import { AppTaggingSecretKind, SiloedTag, type PreTag } from "@aztec-labs/stdlib/logs"
import { bestEffort } from "@obsidion/core/errors"
import type { PinnedOxideDeployment } from "@obsidion/core/oxide"
import {
  awaitingReport,
  LIVE_WITHDRAWAL_PHASES,
  selectContactDirectory,
  tagVouched,
  withdrawalRecipients,
  type BurnMove,
  type PaymentRequest,
  type ReadonlyStore,
  type SipaDeposit,
  type StoredContact,
  type WithdrawalRecord,
} from "@obsidion/front-core/headless"
import {
  classOnlyAddresses,
  DEFAULT_CONTRACTS,
  OxideTokenContract,
  type ContractClasses,
  type MessagePositions,
  type ObsidionAccount,
  type ObsidionWallet,
} from "@obsidion/sdk"
import { payeeName } from "@obsidion/wallet-features/contactName"
import {
  notificationText,
  type ClaimSources,
} from "@obsidion/wallet-features/flows/notifications/notificationText"
import copy from "@obsidion/wallet-features/notifications/notifications.copy"

/** No tag computed for this long after one: the sync ended. */
const QUIET_MS = 5_000
/** Wait before retrying an export whose L1 read failed so Ethereum checks recover automatically. */
const L1_RETRY_MS = 10_000
/** Cap on exponential backoff while L1 stays unreachable. */
const L1_RETRY_MAX_MS = 5 * 60_000
/**
 * L1 blocks to overlap behind the current head so a sweep or withdrawal release that landed
 * between the foreground tracker's last L1 poll and this export is not skipped (~13 min on L1).
 */
const L1_OVERLAP_BLOCKS = 64
/** Maximum L1 block lookback the native check reads in one run (`L1_LOG_RANGE` in lib.rs). */
const L1_LOG_RANGE = 10_000

export interface TransferCheckDeps {
  account: ObsidionAccount
  token: AztecAddress
  node: ObsidionWallet["node"]
  pxe: ObsidionWallet["pxe"]
  nodeUrl: string
  nodeApiKey?: string
  decimals: number
  /** The account's contacts, read at each export. */
  contacts: () => Promise<readonly StoredContact[]>
  /** The rollup a request must name. */
  networkId: string
  contractService: ContractClasses
  /** How far the request scan got; none before its first pass, and then the job reads no request. */
  scannedMessages: () => Promise<MessagePositions | undefined>
  /** The account's requests, read at each export. */
  requests: () => Promise<readonly PaymentRequest[]>
  /** What words a payer's report on a split's share; none in a page that opens no splits. */
  claims?: ReadonlyStore<ClaimSources>
  l1Url: string
  l1Head: () => Promise<bigint>
  deployment: () => Promise<PinnedOxideDeployment>
  /** The account's records, read at each export. */
  deposits: () => Promise<readonly SipaDeposit[]>
  withdrawals: () => Promise<readonly WithdrawalRecord[]>
  moves: () => Promise<readonly (BurnMove & { withdrawalLocalId?: string })[]>
  /** Optional tag computation implementation (defaults to `SiloedTag.compute`). */
  computeTag?: (preTag: PreTag) => Promise<SiloedTag>
  /** Optional persistent store for the last successful L1 inputs across app restarts. */
  lastL1Store?: {
    get: () => Promise<string | undefined>
    set: (value: string) => Promise<void>
  }
}

/** An open split share, with the words of a report by each saved pay method, and by any other. */
function shareClaim(request: PaymentRequest, claims: ClaimSources) {
  const words = (method: number) =>
    notificationText(
      { about: { kind: "claimedPaid", request: { ...request, claimedPaid: { method, at: 0 } } } },
      undefined,
      claims,
    )
  // No pay method has id 0.
  const { title, description } = words(0)
  return {
    id: request.id.toLowerCase(),
    title,
    description,
    byMethod: Object.fromEntries(claims.methods.map(({ id }) => [id, words(id).description])),
  }
}

/** The requests' part of the bundle: what `requests.rs` needs to find a contact's next message. */
async function requestInputs(deps: TransferCheckDeps, book: readonly StoredContact[]) {
  const scanned = await deps.scannedMessages()
  if (!scanned) return undefined
  const boards = await classOnlyAddresses(deps.contractService, DEFAULT_CONTRACTS.noticeboard)
  const requests = await deps.requests()
  const claims = deps.claims?.get()
  // As the bell: nobody the user did not add, and no tag that only a scanned code claims.
  const { contacts } = selectContactDirectory({
    records: book.filter((c) => !c.autoAdded && tagVouched(c)),
    loaded: true,
    failed: false,
  })
  return {
    known: requests.map(({ id }) => id.toLowerCase()),
    // As the bell: only a split's page confirms a report.
    claims: claims
      ? awaitingReport(requests)
          .filter(({ split }) => split)
          .map((request) => shareClaim(request, claims))
      : [],
    boards: boards.map(String),
    networkId: deps.networkId,
    // The scan reads whole blocks, so every message up to its last first message is read.
    fromBlock: (scanned.first?.block ?? 0) + 1,
    contacts: contacts.flatMap(({ addressKind, address, tag }) =>
      addressKind === "aztec-l2" && tag
        ? [
            {
              address,
              tag,
              name: payeeName(contacts, tag),
              next: scanned.next[address.toLowerCase()] ?? 0,
            },
          ]
        : [],
    ),
    asked: copy.incomingRequest.asked,
  }
}

/** The L1 checks' part of the bundle. */
async function l1Inputs(deps: TransferCheckDeps) {
  const [head, { deployment, pinned }, deposits, withdrawals, moves] = await Promise.all([
    deps.l1Head(),
    deps.deployment(),
    deps.deposits(),
    deps.withdrawals(),
    deps.moves(),
  ])
  // ponytail: the bell names a group as one, and ends a bridge-out or a swap after its release, so
  // the job skips them.
  const pending = withdrawals.filter(
    (r) =>
      r.withdrawalId &&
      LIVE_WITHDRAWAL_PHASES.has(r.phase) &&
      !r.intent &&
      !r.groupId &&
      !withdrawalRecipients(r).viaEscrow,
  )
  // A registration's or a new passkey's address pays something other than the balance.
  const own = deposits.filter((d) => d.recipientHash && !d.intent && !d.direct)
  const depositPortal = pinned.portal.toLowerCase()
  const portals = [
    ...new Set([
      ...deployment.bridges.map((b) => b.portal.toLowerCase()),
      ...pending.flatMap((r) => (r.deployment?.portal ? [r.deployment.portal.toLowerCase()] : [])),
    ]),
  ]
  const headNum = Number(head)
  const floorBlock = Math.max(0, headNum - (L1_LOG_RANGE - 1))
  let l1FromBlock = Math.max(0, headNum + 1 - L1_OVERLAP_BLOCKS)
  for (const deposit of own) {
    if (!deposit.rescanFrom) continue
    const rescan = Number(deposit.rescanFrom)
    if (!Number.isFinite(rescan)) continue
    const bounded = Math.max(floorBlock, rescan)
    if (bounded < l1FromBlock) {
      l1FromBlock = bounded
    }
  }
  // Already-claimed or spent deposit message keys so the overlapped L1 scan never re-notifies a
  // deposit the user already claimed in-app.
  const knownDepositKeys = [
    ...new Set([
      ...own.flatMap((d) =>
        (d.sweeps ?? []).flatMap((sweep) =>
          sweep.messageKey ? [sweep.messageKey.toLowerCase()] : [],
        ),
      ),
      ...own.flatMap((d) =>
        (d.pendingSweeps ?? []).flatMap((sweep) =>
          sweep.spent ? [sweep.messageKey.toLowerCase()] : [],
        ),
      ),
    ]),
  ]
  return {
    l1Url: deps.l1Url,
    l1FromBlock,
    // Deposits read only the account's own token, so each amount is in its decimals.
    depositPortal: pinned.portal,
    portals,
    sipaCommitments: own.map((d) => d.recipientHash),
    knownDepositKeys,
    // Swept deposits on the main portal that the L2 cannot claim yet. A spent one settles with no claim.
    pendingDeposits: own
      .flatMap((d) => d.pendingSweeps ?? [])
      .filter(
        (sweep) => !sweep.spent && (!sweep.portal || sweep.portal.toLowerCase() === depositPortal),
      )
      .map(({ messageKey, amount }) => ({ messageKey: messageKey.toLowerCase(), amount })),
    withdrawals: pending.map((record) => {
      const move = record.vaultMove && moves.find((m) => m.withdrawalLocalId === record.localId)
      const words = notificationText({
        about: {
          kind: "bridgeEnded",
          item: { kind: "bridge.withdrawal", record: { ...record, phase: "done" } },
          outcome: "done",
          migration: false,
          ...(move && { move }),
        },
      })
      return { withdrawalId: record.withdrawalId, ...words }
    }),
    deposit: { title: copy.bridge.depositComplete, description: copy.bridge.arrived },
  }
}

const compute = SiloedTag.compute.bind(SiloedTag)

/**
 * Exports the bundle of the account just opened after each sync, in the app on either platform.
 * Returns the stop the account calls as it closes, so no export lands after a sign-out.
 */
export function exportTransferChecks(deps: TransferCheckDeps): () => void {
  const handler =
    typeof window === "undefined" ? undefined : window.webkit?.messageHandlers?.zkmEngine
  if (!handler) return () => {}
  /** Each secret's lowest index the PXE asked for, and its highest index with a log. */
  const secrets = new Map<string, { lowest: number; highest: number }>()
  let pending = new Map<string, { preTag: PreTag; tag: SiloedTag }>()
  let quiet: ReturnType<typeof setTimeout> | undefined
  let l1Retry: ReturnType<typeof setTimeout> | undefined
  let l1RetryDelay = L1_RETRY_MS
  let exporting = false
  let exported = false
  let rerun = false
  let stopped = false
  let lastL1: Awaited<ReturnType<typeof l1Inputs>> | undefined

  const loadPersistedL1 = async (): Promise<Awaited<ReturnType<typeof l1Inputs>> | undefined> => {
    if (!deps.lastL1Store) return undefined
    const raw = await bestEffort("unknown", deps.lastL1Store.get())
    if (!raw) return undefined
    try {
      return JSON.parse(raw) as Awaited<ReturnType<typeof l1Inputs>>
    } catch {
      return undefined
    }
  }

  const runExport = async () => {
    if (exporting) {
      rerun = true
      return
    }
    exporting = true
    try {
      do {
        rerun = false
        await exportBundle()
      } while (rerun && !stopped && pending.size > 0)
    } finally {
      exporting = false
    }
  }

  const exportBundle = async () => {
    // Transfers still export when an L1 read fails.
    const l1 = bestEffort("unknown", l1Inputs(deps))
    const probes = [...pending.entries()]
    pending = new Map()
    let fromBlock: ReturnType<typeof BlockNumber>
    let logs: Awaited<ReturnType<ObsidionWallet["node"]["getPrivateLogsByTags"]>>
    try {
      // The block after the PXE's synced one, not the node's tip: the sync stops a few blocks
      // short of the tip, and a handshake or payment in that gap is the job's to find. The lookups
      // stop before it, so a payment past it never moves its sender's index here.
      const synced = await deps.pxe.getSyncedBlockHeader()
      fromBlock = BlockNumber(synced.globalVariables.blockNumber + 1)
      const batches = chunk(probes, MAX_RPC_LEN).map((batch) =>
        deps.node.getPrivateLogsByTags({ tags: batch.map(([, p]) => p.tag), toBlock: fromBlock }),
      )
      logs = (await Promise.all(batches)).flat()
    } catch (error) {
      // Re-queue probes that were not processed so a transient RPC blip does not drop senders.
      for (const [k, v] of probes) {
        if (!pending.has(k)) pending.set(k, v)
      }
      throw error
    }
    probes.forEach(([, { preTag }], i) => {
      const key = preTag.extendedSecret.secret.toString()
      const entry = secrets.get(key) ?? { lowest: preTag.index, highest: -1 }
      entry.lowest = Math.min(entry.lowest, preTag.index)
      if (logs[i]!.length > 0) entry.highest = Math.max(entry.highest, preTag.index)
      secrets.set(key, entry)
    })
    // A secret with no log yet starts where the PXE starts: past its highest aged index.
    const senders = [...secrets].map(([secret, { lowest, highest }]) => ({
      secret,
      next: highest >= 0 ? highest + 1 : lowest,
    }))
    const resolvedL1 = await l1
    if (resolvedL1) {
      lastL1 = resolvedL1
      l1RetryDelay = L1_RETRY_MS
      clearTimeout(l1Retry)
      l1Retry = undefined
      if (!stopped && deps.lastL1Store) {
        void bestEffort("unknown", deps.lastL1Store.set(JSON.stringify(resolvedL1)))
      }
    } else {
      if (!lastL1) lastL1 = await loadPersistedL1()
      if (!stopped) {
        clearTimeout(l1Retry)
        const delay = l1RetryDelay
        l1RetryDelay = Math.min(l1RetryDelay * 2, L1_RETRY_MAX_MS)
        l1Retry = setTimeout(() => void bestEffort("unknown", runExport()), delay)
      }
      if (probes.length === 0 && exported) return
    }
    if (stopped) return
    const secret = await deps.account.getEncryptionSecret()
    const book = (await bestEffort("unknown", deps.contacts())) ?? []
    const requests = await bestEffort("unknown", requestInputs(deps, book))
    const bundle = {
      nodeUrl: deps.nodeUrl,
      nodeApiKey: deps.nodeApiKey,
      tokenAddress: deps.token.toString(),
      recipient: deps.account.getAddress().toString(),
      addressSecret: secret.toString(),
      transferEventSelector: OxideTokenContract.events.Transfer.eventSelector.toString(),
      decimals: deps.decimals,
      fromBlock: Number(fromBlock),
      senders,
      names: {
        [AztecAddress.ZERO.toString()]: copy.receive.faucet,
        ...Object.fromEntries(
          book.flatMap((c) => (c.tag ? [[c.address.toLowerCase(), c.tag]] : [])),
        ),
      },
      notice: copy.receive,
      ...(requests && { requests }),
      ...lastL1,
    }
    if (stopped) return
    await handler.postMessage({ kind: "transferCheckBundle", body: JSON.stringify(bundle) })
    exported = true
  }

  const computeTag = deps.computeTag ?? compute
  // ponytail: wraps stdlib, as the demo does, so the bundle holds exactly the PXE's secrets. The
  // account opened last replaces the wrapper.
  const wrapped = async (preTag: PreTag) => {
    const tag = await computeTag(preTag)
    if (stopped) return tag
    // zk.money sends with unconstrained delivery only, the one kind the check computes tags for.
    const { app, kind } = preTag.extendedSecret
    if (app.equals(deps.token) && kind === AppTaggingSecretKind.UNCONSTRAINED) {
      pending.set(tag.toString(), { preTag, tag })
      clearTimeout(quiet)
      quiet = setTimeout(() => void bestEffort("unknown", runExport()), QUIET_MS)
    }
    return tag
  }
  SiloedTag.compute = wrapped
  return () => {
    stopped = true
    exported = false
    l1RetryDelay = L1_RETRY_MS
    lastL1 = undefined
    clearTimeout(quiet)
    clearTimeout(l1Retry)
    if (SiloedTag.compute === wrapped) SiloedTag.compute = compute
  }
}
