/**
 * The seam between a group and the pots started inside it. A pot's link reaches the group as a
 * signed `group-pot` entry; from there the group screens summarise it and the pot screen reads the
 * group's tab to settle it in a payout.
 */
import { useEffect, useMemo, useState } from "react"
import { useNavigate } from "react-router-dom"
import { tokenDecimalsForNetwork } from "@obsidion/core/constants"
import {
  checkPotPayout,
  emptyPotStatusSnapshot,
  groupNets,
  POT_ACTIVITY_WINDOW_MS,
  PotSignatureStore,
  PotStatusStore,
  sanitizePotName,
  type GroupLedgerView,
  type GroupPot,
  type PaymentRequest,
  type GroupPotPayoutResolver,
  type PotPayoutEvidence,
} from "@obsidion/front-core"
import type { PaylinkParams, PotProposal } from "@obsidion/sdk"
import { Icon, PrimaryGradientButton } from "@obsidion/web-ds"
import { getConfig } from "../../config/env"
import { accountLocalStorage } from "../../platform/storage/accountLocalStorage"
import { webStorage } from "../../platform/storage/WebStorageAdapter"
import { getSipaDepositGateway } from "../deposit/sipaGateway"
import { loadWalletIdentity } from "../identity/walletIdentity"
import { listLinkRecords, rememberLink, type DraftStorage } from "../paylink/linkRecords"
import { potDateLabel } from "../paylink/NewPotForm"
import type { PotGroupTab } from "../paylink/PotComposers"
import {
  approvalsNeeded,
  describePotProposal,
  groupPotProposals,
  isApproved,
} from "../paylink/potProposals"
import { fragmentOf, sharedPotLinks } from "../paylink/pendingPots"
import { potBalanceOf } from "../paylink/potBalanceView"
import { paylinkEscrowAddress } from "../paylink/potRoster"
import { decodeSplitFragment } from "../paylink/splitLink"
import { money } from "./balanceRows"
import { announcePayoutSettlement, ledgerStore, pendingRoundId, sendMessage } from "./groupActions"
import { groupRoute } from "./groupManifest"
import { approvedAt, observePot, type GroupPotEvent } from "./groupPotEvents"
import { listGroups, loadGroup, normalizeTag, rosterTags } from "./groupStore"

/** One proposal waiting on approvals, as a group screen lists it. */
export interface GroupPotProposalRow {
  hash: string
  action: PotProposal["action"]
  /** "Pay @maya $600". */
  label: string
  /** Who asked, as the pot names them. */
  by: string
  /** Who asked, as a roster tag. */
  byTag?: string
  /** The amount, when the asker is paying themselves from the pot. */
  ask?: string
  memo?: string
  approvals: number
  /** Whether this wallet has approved it. */
  mine: boolean
  proposedAt: number
}

export interface GroupPotSummary {
  fragment: string
  name: string
  /** Everything members added and the pot still has, counted on chain or not. In DAI, at the vault's
   * price for a pot that saves. */
  raised: bigint
  /** What the viewer added that the pot still holds, valued the same way. */
  mine: bigint
  goal?: bigint
  /** The goal date, unix seconds. */
  date?: number
  /** The pot holds sUSDS. */
  saves: boolean
  memberCount: number
  need: number
  creatorOnly: boolean
  ended: boolean
  proposals: GroupPotProposalRow[]
  /** Proposals waiting on the viewer's approval. */
  pendingApprovals: number
  /** Where the pot opens. */
  path: string
  /** Started, adds, approved payments and the ending, for the group feed. */
  events: GroupPotEvent[]
}

const potPath = (fragment: string) => `/pots/pot#${fragment}`

function myPotTag(): string {
  return normalizeTag(loadWalletIdentity()?.handle ?? "")
}

/**
 * Remember a pot link. A pot new to this device and started inside the activity window starts from
 * an empty read, so what members added before this device first reads it is news; an older one, as
 * on a restored device, stays quiet.
 */
function rememberPot(
  storage: DraftStorage,
  fragment: string,
  role: "created" | "opened",
  startedAt: number,
): boolean {
  const fresh = !listLinkRecords(storage).some((r) => r.fragment === fragment)
  const params = decodeSplitFragment(fragment)
  const name = sanitizePotName(params.name)
  const memberCount = params.members?.length ?? 0
  rememberLink(
    storage,
    { fragment, flavor: "split", role, detail: `${memberCount} members`, name },
    startedAt,
  )
  if (fresh && Date.now() - startedAt < POT_ACTIVITY_WINDOW_MS) {
    void paylinkEscrowAddress(fragment, params)
      .then((address) =>
        PotStatusStore.get(webStorage).seed(
          address.toString(),
          emptyPotStatusSnapshot({ fragment, ...(name ? { name } : {}) }, memberCount),
        ),
      )
      .catch(() => undefined)
  }
  return fresh
}

/** Remember every group pot this wallet is in, so its signatures and status are tracked. */
export async function attachGroupPots(storage: DraftStorage = accountLocalStorage): Promise<void> {
  const me = myPotTag()
  if (!me) return
  for (const group of listGroups(storage)) {
    for (const pot of await ledgerStore()
      .listPots(group.groupId)
      .catch(() => [])) {
      try {
        const params = decodeSplitFragment(pot.potFragment)
        if (!(params.memberTags ?? []).map(normalizeTag).includes(me)) continue
        rememberPot(
          storage,
          pot.potFragment,
          normalizeTag(pot.by) === me ? "created" : "opened",
          pot.startedAt,
        )
      } catch {
        // A pot link this build cannot read is skipped.
      }
    }
  }
}

/**
 * Remember every pot delivered in chat that lists this wallet, before the member opens it, so its
 * signatures, joins and status are tracked. Returns whether any was new.
 */
export function attachDeliveredPots(
  rows: PaymentRequest[],
  storage: DraftStorage = accountLocalStorage,
): boolean {
  const me = loadWalletIdentity()?.address?.toLowerCase()
  if (!me) return false
  const known = new Set(listLinkRecords(storage).map((r) => r.fragment))
  let attached = false
  for (const link of sharedPotLinks(rows)) {
    if (link.kind === "group" || known.has(link.fragment)) continue
    try {
      const members = decodeSplitFragment(link.fragment).members ?? []
      if (!members.some((m) => m.toString().toLowerCase() === me)) continue
      if (rememberPot(storage, link.fragment, "opened", link.createdAt)) attached = true
    } catch {
      // A pot link this build cannot read is skipped.
    }
  }
  return attached
}

/**
 * A pot this wallet shared from another of its devices. Held as created when this wallet is slot 0,
 * where the creator sits, else as opened; `null` when the link is not a pot this wallet is in.
 * `startedAt` keeps a pot read back from history from announcing its old activity as new.
 */
export function attachOwnPot(
  url: string,
  storage: DraftStorage = accountLocalStorage,
  startedAt = Date.now(),
): { inserted: boolean } | null {
  const me = loadWalletIdentity()?.address?.toLowerCase()
  const fragment = fragmentOf(url)
  if (!me || !fragment) return null
  try {
    const members = decodeSplitFragment(fragment).members ?? []
    const slot = members.findIndex((m) => m.toString().toLowerCase() === me)
    if (slot < 0) return null
    return {
      inserted: rememberPot(storage, fragment, slot === 0 ? "created" : "opened", startedAt),
    }
  } catch {
    return null
  }
}

/** A one-leg payment to the member who proposed it. */
function selfPay(p: PotProposal, proposer: string | undefined): boolean {
  return (
    p.action === "pay" &&
    p.legs.length === 1 &&
    !!proposer &&
    p.legs[0]!.to.toString().toLowerCase() === proposer.toLowerCase()
  )
}

async function summarise(entry: GroupPot): Promise<GroupPotSummary | undefined> {
  const fragment = entry.potFragment
  let params: PaylinkParams
  try {
    params = decodeSplitFragment(fragment)
  } catch {
    return undefined
  }
  const memberCount = params.members?.length ?? 0
  const mode = params.potMode ?? "multisig"
  const threshold = params.potThreshold ?? memberCount
  const tags = (params.memberTags ?? []).map(normalizeTag)
  const meIdx = tags.indexOf(myPotTag())
  const decimals = tokenDecimalsForNetwork(getConfig().network)
  const address = await paylinkEscrowAddress(fragment, params)
    .then((a) => a.toString())
    .catch(() => undefined)
  const snapshot = address ? await PotStatusStore.get(webStorage).get(address) : null
  const rows = address ? await PotSignatureStore.get(webStorage).list(address) : []
  const groups = groupPotProposals(rows, memberCount)
  const now = Date.now() / 1000
  const who = (address: string) => {
    const idx = (params.members ?? []).findIndex(
      (m) => m.toString().toLowerCase() === address.toLowerCase(),
    )
    return idx === meIdx ? "You" : tags[idx] ? `@${tags[idx]}` : "someone"
  }
  const saves = !!params.potArrivalPortal && !params.potArrivalPortal.isZero()
  const sync = saves ? await import("../paylink/potSavingsSync") : undefined
  const price = sync ? await sync.potSharePrice().catch(() => undefined) : undefined
  const dai = (shares: bigint) => (sync ? sync.potValue(shares, price?.sharePrice) : shares)
  const proposals = groups
    .filter((g) => Number(g.proposal.validUntil) > now && !isApproved(g.signers, mode, threshold))
    .map((g) => ({
      hash: g.hash,
      action: g.proposal.action,
      label: describePotProposal(
        g.proposal,
        who,
        (v) => money(dai(v), decimals),
        (params.members ?? []).map((m) => m.toString()),
      ),
      by: g.proposer === meIdx ? "You" : tags[g.proposer] ? `@${tags[g.proposer]}` : "someone",
      ...(tags[g.proposer] ? { byTag: tags[g.proposer] } : {}),
      ...(selfPay(g.proposal, params.members?.[g.proposer]?.toString())
        ? { ask: money(dai(g.proposal.legs[0]!.amount), decimals) }
        : {}),
      ...(g.proposal.memo ? { memo: g.proposal.memo } : {}),
      approvals: mode === "creator-only" ? (g.signers.includes(0) ? 1 : 0) : g.signers.length,
      mine: g.signers.includes(meIdx),
      proposedAt: g.proposedAt,
    }))
  const held = BigInt(snapshot?.held ?? "0")
  const records = saves ? undefined : getSipaDepositGateway().records()
  const { total, perMember } = potBalanceOf({
    status: {
      slots: (snapshot?.slots ?? []).map(BigInt),
      held,
      ended: snapshot?.ended ?? null,
      contributions: (snapshot?.contributions ?? []).map((c) => ({
        memberIndex: c.memberIndex,
        amount: BigInt(c.amount),
      })),
    },
    fragment,
    decimals,
    ...(address && sync ? { arrivals: sync.potPendingArrivals(address) } : {}),
    ...(records ? { records } : {}),
  })
  const raised = dai(total)
  const name = sanitizePotName(params.name) ?? entry.name ?? "Pot"
  const need = approvalsNeeded(mode, threshold)
  const id = address ?? fragment
  const base = { fragment, name }
  const events: GroupPotEvent[] = [
    {
      ...base,
      kind: "started",
      key: `started:${id}`,
      at: entry.startedAt,
      by: entry.by,
      ...(params.potGoal ? { goal: params.potGoal } : {}),
    },
  ]
  if (address) {
    const log = observePot(accountLocalStorage, address, {
      perMember,
      ended: snapshot?.ended ?? null,
      at: snapshot?.seenAt ?? Date.now(),
    })
    log.adds.forEach((add, i) =>
      events.push({
        ...base,
        kind: "add",
        key: `add:${id}:${i}`,
        at: add.at,
        ...(tags[add.member] ? { tag: tags[add.member] } : {}),
        amount: dai(BigInt(add.amount)),
      }),
    )
    if (log.ended) {
      events.push({
        ...base,
        kind: "ended",
        key: `ended:${id}`,
        at: log.ended.at,
        ended: log.ended.as,
      })
    }
  }
  // Payments only: an approved close or refund shows as the ending.
  for (const g of groups) {
    if (g.proposal.action !== "pay" || !isApproved(g.signers, mode, threshold)) continue
    const at = approvedAt(g.rows, need, mode === "creator-only")
    if (at === undefined) continue
    events.push({
      ...base,
      kind: "approved",
      key: `approved:${g.hash}`,
      at,
      label: describePotProposal(
        g.proposal,
        who,
        (v) => money(dai(v), decimals),
        (params.members ?? []).map((m) => m.toString()),
      ),
    })
  }
  return {
    fragment,
    name,
    raised,
    mine: meIdx >= 0 ? dai(perMember[meIdx] ?? 0n) : 0n,
    ...(params.potGoal ? { goal: params.potGoal } : {}),
    ...(params.potDate ? { date: params.potDate } : {}),
    saves,
    memberCount,
    need,
    creatorOnly: mode === "creator-only",
    ended: !!snapshot?.ended,
    proposals,
    pendingApprovals: proposals.filter((p) => !p.mine).length,
    path: potPath(fragment),
    events,
  }
}

/** The pot a group shows: the newest one still open, else the newest. */
export const pickPot = (pots: readonly GroupPotSummary[]): GroupPotSummary | undefined =>
  pots.find((p) => !p.ended) ?? pots[0]

/** Every pot started in each of `groupIds`, newest first. */
function useGroupPotSummaries(groupIds: string[]): Map<string, GroupPotSummary[]> {
  const [pots, setPots] = useState<Map<string, GroupPotSummary[]>>(() => new Map())
  const key = groupIds.join("|")
  useEffect(() => {
    let live = true
    const read = async () => {
      const next = new Map<string, GroupPotSummary[]>()
      for (const groupId of groupIds) {
        const entries = await ledgerStore()
          .listPots(groupId)
          .catch(() => [])
        const summaries: GroupPotSummary[] = []
        for (const entry of [...entries].reverse()) {
          const summary = await summarise(entry).catch(() => undefined)
          if (summary) summaries.push(summary)
        }
        next.set(groupId, summaries)
      }
      if (live) setPots(next)
    }
    void read()
    const refresh = () => void read()
    const stops = [
      ledgerStore().subscribe(refresh),
      PotStatusStore.get(webStorage).subscribe(refresh),
      PotSignatureStore.get(webStorage).subscribe(refresh),
    ]
    return () => {
      live = false
      stops.forEach((stop) => stop())
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key])
  return pots
}

/** The pot to show per group id. */
export function useGroupPots(groupIds: string[]): Map<string, GroupPotSummary> {
  const all = useGroupPotSummaries(groupIds)
  return useMemo(() => {
    const out = new Map<string, GroupPotSummary>()
    for (const [groupId, pots] of all) {
      const pick = pickPot(pots)
      if (pick) out.set(groupId, pick)
    }
    return out
  }, [all])
}

const NO_POTS: GroupPotSummary[] = []

/** Every pot started in one group, newest first. */
export function useGroupPotList(groupId: string): GroupPotSummary[] {
  return useGroupPotSummaries([groupId]).get(groupId) ?? NO_POTS
}

/** Opens the pot screen on one of its sub-screens. */
export interface PotRouteState {
  potScreen?: "add" | "propose"
  proposal?: string
}

/** The group's open pot on its home, or the way to start one. Rate and approvals stay on the pot. */
export function GroupPotCard({ groupId, pot }: { groupId: string; pot?: GroupPotSummary }) {
  const navigate = useNavigate()
  const decimals = tokenDecimalsForNetwork(getConfig().network)
  if (!pot || pot.ended) {
    return (
      <div className="ww-group-slot">
        <span className="ww-group-slot__icon">
          <Icon name="lock" size={14} />
        </span>
        <span className="ww-links__text">
          <b>{pot ? `${potTitle(pot.name)} has ended` : "No pot yet"}</b>
          <span className="ww-links__sub">Pool money, then pay from it together</span>
        </span>
        <button
          type="button"
          className="zkm-btn-reset zkm-pressable ww-pot-pill"
          data-primary=""
          onClick={() => navigate(groupRoute(groupId, "pot"))}
        >
          Start a pot
        </button>
      </div>
    )
  }
  const open = (state: PotRouteState) => navigate(pot.path, { state })
  const percent = pot.goal && pot.goal > 0n ? Number((pot.raised * 100n) / pot.goal) : 0
  return (
    <div className="ww-group-pot">
      <button
        type="button"
        className="zkm-btn-reset zkm-pressable ww-group-stack"
        aria-label={potTitle(pot.name)}
        onClick={() => open({})}
      >
        <span className="ww-group-pot__line">
          <span>
            <b>{potTitle(pot.name)}</b> <b data-amount="">{money(pot.raised, decimals)}</b>
          </span>
          {pot.goal
            ? `of ${money(pot.goal, decimals)}${pot.date ? ` by ${potDateLabel(pot.date)}` : ""}`
            : ""}
        </span>
        {pot.goal && <ProgressBar percent={percent} />}
      </button>
      <div className="ww-group-pot__buttons">
        <PrimaryGradientButton title="Add to the pot" onClick={() => open({ potScreen: "add" })} />
        <PrimaryGradientButton
          title="Propose"
          buttonStyle="dark"
          style={{ background: "rgba(255, 255, 255, 0.08)" }}
          onClick={() => open({ potScreen: "propose" })}
        />
      </div>
    </div>
  )
}

/** Fragments of every pot started in one of `groupIds`; the Pots list leaves those to their group. */
export function useGroupPotFragments(groupIds: string[]): Set<string> {
  const [fragments, setFragments] = useState<Set<string>>(() => new Set())
  const key = groupIds.join("|")
  useEffect(() => {
    let live = true
    const read = async () => {
      const pots = await Promise.all(
        groupIds.map((id) =>
          ledgerStore()
            .listPots(id)
            .catch(() => []),
        ),
      )
      if (live) setFragments(new Set(pots.flat().map((p) => p.potFragment)))
    }
    void read()
    const stop = ledgerStore().subscribe(() => void read())
    return () => {
      live = false
      stop()
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key])
  return fragments
}

/**
 * The group a pot was started in, as the pot screen needs it: the tab to settle in a payout, the
 * check an approver runs on a payout that settles it, and what to record once it has run.
 */
export function usePotGroupTab(params: PaylinkParams | null): PotGroupTab | undefined {
  const navigate = useNavigate()
  const groupId = params?.potGroupId
  const [ledger, setLedger] = useState<GroupLedgerView>()
  useEffect(() => {
    if (!groupId) return
    const read = () =>
      void ledgerStore()
        .list(groupId)
        .then(setLedger)
        .catch(() => undefined)
    read()
    return ledgerStore().subscribe((id) => {
      if (id === groupId.toLowerCase()) read()
    })
  }, [groupId])
  const group = groupId ? loadGroup(accountLocalStorage, groupId) : null
  if (!group || !params) return undefined
  const tab: PotGroupTab = {
    name: group.name ?? "the group",
    onOpenGroup: () => navigate(groupRoute(group.groupId)),
    onComment: (text) => sendMessage(group, myPotTag(), text).then(() => undefined),
  }
  if (!ledger) return tab
  let nets
  try {
    nets = groupNets(ledger.expenses, rosterTags(group), ledger.settled)
  } catch {
    return tab
  }
  const settles = { groupId: group.groupId, round: pendingRoundId(group, ledger) }
  const evidence = (p: PotProposal): PotPayoutEvidence | undefined =>
    p.action === "close" && p.settles?.groupId === group.groupId
      ? {
          round: p.settles.round,
          memberTags: params.memberTags ?? [],
          shares: p.shares.slice(0, params.members?.length ?? 0),
        }
      : undefined
  return {
    ...tab,
    settle: { nets, settles },
    payoutProblem: (p) => {
      const payout = evidence(p)
      if (!payout) return null
      const checked = checkPotPayout(payout, {
        groupId: group.groupId,
        roster: rosterTags(group),
        expenses: ledger.expenses,
        settled: ledger.settled.filter((edge) => edge.round !== payout.round),
      })
      return checked.ok ? null : "This payout doesn't match the group's tab on this device."
    },
    onPayout: (p, txHash) => {
      const payout = evidence(p)
      if (!payout) return
      void announcePayoutSettlement(group, myPotTag(), payout, txHash).catch((e) =>
        console.warn("[groups] payout settlement not recorded", e),
      )
    },
  }
}

/** The approved payouts of a group's pots that settle `round`, for the ledger ingest. */
export function createGroupPotPayoutResolver(): GroupPotPayoutResolver {
  return {
    async resolvePotPayouts(groupId: string, round: string): Promise<PotPayoutEvidence[]> {
      const out: PotPayoutEvidence[] = []
      for (const pot of await ledgerStore().listPots(groupId)) {
        try {
          const params = decodeSplitFragment(pot.potFragment)
          const n = params.members?.length ?? 0
          const address = await paylinkEscrowAddress(pot.potFragment, params)
          const rows = await PotSignatureStore.get(webStorage).list(address.toString())
          for (const g of groupPotProposals(rows, n)) {
            const p = g.proposal
            if (p.action !== "close" || p.settles?.groupId !== groupId) continue
            if (p.settles.round !== round) continue
            if (!isApproved(g.signers, params.potMode ?? "multisig", params.potThreshold ?? n)) {
              continue
            }
            out.push({ round, memberTags: params.memberTags ?? [], shares: p.shares.slice(0, n) })
          }
        } catch {
          // A pot this device cannot read settles nothing.
        }
      }
      return out
    },
  }
}

/** `Flights pot`: a pot's name as a group screen says it. */
export const potTitle = (name: string): string => (/\bpot$/i.test(name) ? name : `${name} pot`)

/** `"Flights pot · earning"` over `"$1,240 of $2,000"` and a progress bar, as a group row shows it. */
export function GroupPotStrip({ pot, decimals }: { pot: GroupPotSummary; decimals: number }) {
  const percent =
    pot.goal && pot.goal > 0n ? Number((pot.raised * 100n) / pot.goal) : pot.raised > 0n ? 100 : 0
  return (
    <span className="ww-pot-strip">
      <span className="ww-links__text" style={{ gap: 6 }}>
        <span className="ww-pot-row" style={{ minHeight: 0 }}>
          <b className="ww-pot-row__who">
            {potTitle(pot.name)}
            {pot.saves ? " · earning" : ""}
          </b>
          <span>
            {money(pot.raised, decimals)}
            {pot.goal ? ` of ${money(pot.goal, decimals)}` : ""}
          </span>
        </span>
        <ProgressBar percent={percent} />
      </span>
      {pot.pendingApprovals > 0 && (
        <span className="ww-pot-badge" aria-label={`${pot.pendingApprovals} waiting`}>
          {pot.pendingApprovals}
        </span>
      )}
    </span>
  )
}

export function ProgressBar({ percent }: { percent: number }) {
  const clamped = Math.max(0, Math.min(100, Math.round(percent)))
  return (
    <span
      className="ww-pot-bar"
      role="progressbar"
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={clamped}
    >
      <i style={{ width: `${clamped}%` }} />
    </span>
  )
}
