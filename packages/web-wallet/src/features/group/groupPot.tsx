/**
 * The seam between a group and the pots started inside it. A pot's link reaches the group as a
 * signed `group-pot` entry; from there the group screens summarise it and the pot screen reads the
 * group's tab to settle it in a payout.
 */
import { useEffect, useState } from "react"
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
  type PaymentRequest,
  type GroupPotPayoutResolver,
  type PotPayoutEvidence,
  type SavingsPosition,
} from "@obsidion/front-core"
import type { PaylinkParams, PotProposal } from "@obsidion/sdk"
import { PrimaryGradientButton, RowChevron, SettingsRow } from "@obsidion/web-ds"
import { getConfig } from "../../config/env"
import { accountLocalStorage } from "../../platform/storage/accountLocalStorage"
import { webStorage } from "../../platform/storage/WebStorageAdapter"
import { getSipaDepositGateway } from "../deposit/sipaGateway"
import { loadWalletIdentity } from "../identity/walletIdentity"
import { listLinkRecords, rememberLink, type DraftStorage } from "../paylink/linkRecords"
import { potDateLabel, savingsRate } from "../paylink/NewPotForm"
import type { PotGroupTab } from "../paylink/PotComposers"
import {
  approvalsNeeded,
  describePotProposal,
  groupPotProposals,
  isApproved,
} from "../paylink/potProposals"
import { sharedPotLinks } from "../paylink/pendingPots"
import { potBalanceOf } from "../paylink/potBalanceView"
import { paylinkEscrowAddress } from "../paylink/potRoster"
import { potSavingsPosition, PotTickingFigure } from "../paylink/potSavingsEstimate"
import { decodeSplitFragment } from "../paylink/splitLink"
import { money } from "./balanceRows"
import { ProposalCard } from "./GroupFeedItem"
import { announcePayoutSettlement, ledgerStore, pendingRoundId, sendMessage } from "./groupActions"
import { groupRoute } from "./groupManifest"
import { listGroups, loadGroup, normalizeTag, rosterTags, type GroupRecord } from "./groupStore"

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
  /** An open pot that saves: `raised` as a position, so it ticks. */
  position?: SavingsPosition
  goal?: bigint
  /** The goal date, unix seconds. */
  date?: number
  /** The pot holds sUSDS. */
  saves: boolean
  /** A pot that saves: "4.5% a year", once the rate is read. */
  rate?: string
  /** A pot that saves: what the shares held have earned, in DAI. */
  earned: bigint
  memberCount: number
  need: number
  creatorOnly: boolean
  ended: boolean
  proposals: GroupPotProposalRow[]
  /** Proposals waiting on the viewer's approval. */
  pendingApprovals: number
  /** Where the pot opens. */
  path: string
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

/** A one-leg payment to the member who proposed it. */
function selfPay(p: PotProposal, proposer: string | undefined): boolean {
  return (
    p.action === "pay" &&
    p.legs.length === 1 &&
    !!proposer &&
    p.legs[0]!.to.toString().toLowerCase() === proposer.toLowerCase()
  )
}

async function summarise(fragment: string, name?: string): Promise<GroupPotSummary | undefined> {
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
  const { total } = potBalanceOf({
    status: {
      slots: (snapshot?.slots ?? []).map(BigInt),
      held,
      ended: snapshot?.ended ?? null,
    },
    fragment,
    decimals,
    ...(address && sync ? { arrivals: sync.potPendingArrivals(address) } : {}),
    ...(records ? { records } : {}),
  })
  const rate = savingsRate(price?.apy)
  const raised = dai(total)
  const position = potSavingsPosition(total, raised, price, !snapshot?.ended)
  return {
    fragment,
    name: sanitizePotName(params.name) ?? name ?? "Pot",
    raised,
    ...(position ? { position } : {}),
    ...(params.potGoal ? { goal: params.potGoal } : {}),
    ...(params.potDate ? { date: params.potDate } : {}),
    saves,
    ...(rate ? { rate } : {}),
    earned: sync && price && address ? sync.potEarned(address, held, price.sharePrice) : 0n,
    memberCount,
    need: approvalsNeeded(mode, threshold),
    creatorOnly: mode === "creator-only",
    ended: !!snapshot?.ended,
    proposals,
    pendingApprovals: proposals.filter((p) => !p.mine).length,
    path: potPath(fragment),
  }
}

/** The pot to show per group id: the newest one still open, else the newest. */
export function useGroupPots(groupIds: string[]): Map<string, GroupPotSummary> {
  const [pots, setPots] = useState<Map<string, GroupPotSummary>>(() => new Map())
  const key = groupIds.join("|")
  useEffect(() => {
    let live = true
    const read = async () => {
      const next = new Map<string, GroupPotSummary>()
      for (const groupId of groupIds) {
        const entries = await ledgerStore()
          .listPots(groupId)
          .catch(() => [])
        const summaries: GroupPotSummary[] = []
        for (const entry of [...entries].reverse()) {
          const summary = await summarise(entry.potFragment, entry.name).catch(() => undefined)
          if (summary) summaries.push(summary)
        }
        const pick = summaries.find((s) => !s.ended) ?? summaries[0]
        if (pick) next.set(groupId, pick)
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

/** Opens the pot screen on one of its sub-screens. */
export interface PotRouteState {
  potScreen?: "add" | "propose"
  proposal?: string
}

/** The pot card on the group home, or the way to start one. */
export function GroupPotCard({ group, desk }: { group: GroupRecord; desk?: boolean }) {
  const navigate = useNavigate()
  const pot = useGroupPots([group.groupId]).get(group.groupId)
  const decimals = tokenDecimalsForNetwork(getConfig().network)
  const savingsOff = useSavingsOffered(pot !== undefined && !pot.saves)
  if (!pot || pot.ended) {
    return (
      <div style={desk ? undefined : { marginTop: 16 }}>
        <SettingsRow
          label="Start a pot"
          labelSize={15}
          description="Collect money up front to save as you spend."
          onClick={() => navigate(groupRoute(group.groupId, "pot"))}
          trailing={<RowChevron />}
        />
      </div>
    )
  }
  const open = (state: PotRouteState) => navigate(pot.path, { state })
  const percent = pot.goal && pot.goal > 0n ? Number((pot.raised * 100n) / pot.goal) : 0
  const raised = (
    <PotTickingFigure
      position={pot.position ?? null}
      plain={money(pot.raised, decimals, { cents: true })}
      decimals={decimals}
    />
  )
  const target = pot.goal
    ? `of ${money(pot.goal, decimals)}${pot.date ? ` by ${potDateLabel(pot.date)}` : ""}`
    : ""
  const savings = potSavingsLine({ ...pot, savingsOff }, (v) => money(v, decimals))
  return (
    <div className="ww-group-pot">
      <button
        type="button"
        className="zkm-btn-reset zkm-pressable ww-group-pot__line"
        onClick={() => open({})}
      >
        <b>{potTitle(pot.name)}</b>
        <span style={{ fontSize: 12 }}>
          {pot.creatorOnly ? "Creator approves" : `${pot.need} of ${pot.memberCount} approve`}
        </span>
      </button>
      {desk ? (
        <b style={{ fontSize: 26, letterSpacing: -0.5 }}>{raised}</b>
      ) : (
        <span className="ww-group-pot__line">
          <b data-size="lg">{raised}</b>
          {target}
        </span>
      )}
      {pot.goal && <ProgressBar percent={percent} />}
      {desk ? (
        <span className="ww-pot-hint">
          {[target, savings && savings.charAt(0).toLowerCase() + savings.slice(1)]
            .filter(Boolean)
            .join(" · ")}
        </span>
      ) : (
        savings && <span className="ww-pot-hint">{savings}</span>
      )}
      <div className="ww-group-pot__buttons">
        <PrimaryGradientButton
          title={desk ? "Add" : "Add to the pot"}
          onClick={() => open({ potScreen: "add" })}
        />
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

/** Whether savings can be had here, read once for a pot that does not save. */
function useSavingsOffered(ask: boolean): boolean {
  const [offered, setOffered] = useState(false)
  useEffect(() => {
    if (!ask) return
    let live = true
    void import("../paylink/potSavingsSync")
      .then((sync) => sync.potSavingsChoice())
      .then((choice) => live && setOffered(!!choice))
    return () => {
      live = false
    }
  }, [ask])
  return offered
}

/**
 * "Earning 4.5% a year · +$3.20 so far" for a pot that saves; "Savings off" for one made without
 * it where savings can be had; nothing where it cannot.
 */
export function potSavingsLine(
  pot: Pick<GroupPotSummary, "saves" | "rate" | "earned"> & { savingsOff?: boolean },
  fmt: (v: bigint) => string,
): string | undefined {
  if (!pot.saves) return pot.savingsOff ? "Savings off" : undefined
  const head = pot.rate ? `Earning ${pot.rate}` : "Savings"
  return pot.earned > 0n ? `${head} · +${fmt(pot.earned)} so far` : head
}

/** The group pot's proposals still waiting on approvals, for the group's activity. */
export function GroupPotProposals({ group, desk }: { group: GroupRecord; desk?: boolean }) {
  const navigate = useNavigate()
  const pot = useGroupPots([group.groupId]).get(group.groupId)
  const [later, setLater] = useState<ReadonlySet<string>>(() => new Set())
  if (!pot || pot.ended || pot.proposals.length === 0) return null
  return (
    <>
      {pot.proposals
        .filter((p) => !later.has(p.hash))
        .map((p) => (
          <ProposalCard
            key={p.hash}
            proposal={p}
            need={pot.need}
            potName={pot.name}
            desk={!!desk}
            onOpen={() => navigate(pot.path, { state: { proposal: p.hash } })}
            {...(desk ? { onLater: () => setLater(new Set(later).add(p.hash)) } : {})}
          />
        ))}
    </>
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
    onOpenChat: () => navigate(groupRoute(group.groupId, "chat")),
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
