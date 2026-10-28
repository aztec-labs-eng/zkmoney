/**
 * The bell's pots and groups: the records it reads them from, the watcher that reports what two
 * reads of a pot tell, and the words of each entry. Only where split links are enabled.
 */
import { potProposalFromWire } from "@obsidion/sdk"
import { tokenDecimalsForNetwork } from "@obsidion/core/constants"
import {
  GroupLedgerStore,
  PotSignatureStore,
  PotStatusStore,
  bestEffort,
  derived,
  legacyStore,
  normalizeTag,
  potActivityEvents,
  type Notifications,
  type PaymentRequest,
  type PotGroupRecords,
  type PotRun,
  type PotSources,
  type PotStatusSnapshot,
  type ReadonlyStore,
  type Sourced,
} from "@obsidion/front-core"
import { getConfig } from "../../config/env"
import { fmt } from "../../lib/fmt"
import { accountLocalStorage } from "../../platform/storage/accountLocalStorage"
import { webStorage } from "../../platform/storage/WebStorageAdapter"
import { listGroups } from "../group/groupStore"
import type { WalletIdentity } from "../identity/walletIdentity"
import { loadWalletIdentity } from "../identity/walletIdentity"
import { potPaymentRecipients } from "../paylink/potProposals"
import { knownPotContexts } from "../paylink/potRoster"
import { decodeSplitFragment, potActivityStore, splitMemberIndex } from "../paylink/splitLink"
import copy from "./potNotifications.copy"
import { potProposalWords } from "./potNotificationText"

/** The build's split-links flag; off until boot config has resolved, which the app does first. */
function splitLinksOn(): boolean {
  try {
    return getConfig().splitLinksEnabled
  } catch {
    return false
  }
}

const decimals = () => tokenDecimalsForNetwork(getConfig().network)
const signatureStore = () => PotSignatureStore.get(webStorage)
const ledgerStore = () => GroupLedgerStore.get(webStorage)

type Signatures = PotSources["signatures"]

const NO_SIGNATURES: Signatures = []
const NO_GROUPS: readonly PotGroupRecords[] = []

/** The signatures this device holds for each pot it holds a link for. */
function signatureRecords(): ReadonlyStore<Sourced<Signatures>> {
  return legacyStore<Signatures>(
    {
      read: async () => {
        const pots = await knownPotContexts(accountLocalStorage)
        return Promise.all(
          pots.map(async (pot) => ({ pot, rows: await signatureStore().list(pot.potAddress) })),
        )
      },
      subscribe: (onChange) => signatureStore().subscribe(onChange),
    },
    NO_SIGNATURES,
  )
}

/** Every group this device belongs to, with its ledger, chat and pots. */
function groupRecords(): ReadonlyStore<Sourced<readonly PotGroupRecords[]>> {
  return legacyStore<readonly PotGroupRecords[]>(
    {
      read: () =>
        Promise.all(
          listGroups(accountLocalStorage).map(async (g) => {
            const [view, chat, pots] = await Promise.all([
              ledgerStore().list(g.groupId),
              ledgerStore().listChat(g.groupId),
              ledgerStore().listPots(g.groupId),
            ])
            return { groupId: g.groupId, ...(g.name ? { name: g.name } : {}), view, chat, pots }
          }),
        ),
      subscribe: (onChange) => ledgerStore().subscribe(onChange),
    },
    NO_GROUPS,
  )
}

/** What the bell reads pots and groups from; undefined where split links are off or before boot
 * config resolves. */
export function potSources(
  requests: ReadonlyStore<readonly PaymentRequest[]>,
  requestsLoaded: ReadonlyStore<boolean>,
  identity: ReadonlyStore<Sourced<WalletIdentity | null>>,
): ReadonlyStore<PotSources | undefined> {
  if (!splitLinksOn()) {
    return derived([requests] as const, () => undefined)
  }
  return derived(
    [requests, requestsLoaded, identity, signatureRecords(), groupRecords()] as const,
    (rows, rowsLoaded, who, signatures, groups) => ({
      me: normalizeTag(who.value?.handle ?? "") ?? "",
      requests: rows,
      signatures: signatures.value,
      groups: groups.value,
      loaded: rowsLoaded && who.loaded && signatures.loaded && groups.loaded,
    }),
  )
}

/** A pot's amounts in DAI: a pot that saves converts its shares at the current price. */
async function potValue(fragment: string): Promise<(atomic: bigint) => bigint> {
  const portal = decodeSplitFragment(fragment).potArrivalPortal
  if (!portal || portal.isZero()) return (v) => v
  const sync = await import("../paylink/potSavingsSync")
  const { sharePrice } = await sync.potSharePrice()
  return (v) => sync.potValue(v, sharePrice)
}

/** The proposals this device holds that ran between two reads, as the viewer sees them. */
async function potRuns(
  pot: string,
  previous: PotStatusSnapshot,
  next: PotStatusSnapshot,
  value: (atomic: bigint) => bigint,
): Promise<PotRun[]> {
  if (!previous.ran || !next.ran) return []
  const fresh = next.ran.filter((h) => !previous.ran!.includes(h))
  if (!fresh.length) return []
  const rows = await signatureStore()
    .list(pot)
    .catch(() => [])
  const me = loadWalletIdentity()?.address?.toLowerCase()
  const members = (decodeSplitFragment(next.fragment).members ?? []).map(String)
  return fresh.flatMap((hash) => {
    const row = rows.find((r) => r.proposalHash.toLowerCase() === hash)
    if (!row) return []
    const proposal = row.proposal
    const paysMe =
      !!me &&
      potPaymentRecipients(potProposalFromWire(proposal), members).some(
        (r) => r.toLowerCase() === me,
      )
    const detail = potProposalWords(next.fragment, proposal, "past", value)
    return [{ hash, proposal, paysMe, ...(detail ? { detail } : {}) }]
  })
}

/** Whether this device ran anything on the pot since `sinceMs`. */
function ranHere(potAddress: string, sinceMs: number): boolean {
  return potActivityStore()
    .list()
    .some((r) => r.kind === "run" && r.potAddress?.toLowerCase() === potAddress && r.at >= sinceMs)
}

/** Reports what each new read of a pot tells, once. Returns the stop. */
export function watchPotActivity(notifications: Pick<Notifications, "record">): () => void {
  if (!splitLinksOn()) return () => {}
  void bestEffort("unknown", potActivityStore().load())
  let chain = Promise.resolve()
  const report = async (
    pot: string,
    previous: PotStatusSnapshot | null,
    next: PotStatusSnapshot,
  ) => {
    if (!previous) return
    const params = decodeSplitFragment(next.fragment)
    const me = loadWalletIdentity()?.address
    const value = await potValue(next.fragment).catch(() => (v: bigint) => v)
    const events = potActivityEvents(pot, previous, next, {
      me: me ? splitMemberIndex(params, me) : -1,
      who: (i) => {
        const tag = params.memberTags?.[i]
        const clean = tag ? normalizeTag(tag) : undefined
        return clean ? `@${clean}` : fmt(copy.member, { n: i + 1 })
      },
      value,
      decimals: decimals(),
      runs: await potRuns(pot, previous, next, value),
      ranHere: ranHere(pot, previous.seenAt),
    })
    for (const event of events) await notifications.record(event)
  }
  return PotStatusStore.get(webStorage).subscribe((pot, previous, next) => {
    chain = chain.then(() => bestEffort("unknown", report(pot, previous, next)).then(() => {}))
  })
}
