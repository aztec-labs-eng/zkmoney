import { useCallback, useEffect, useMemo, useRef, useState } from "react"
import { useLocation, useNavigate } from "react-router-dom"
import { type PaylinkParams, type PotMemberSignature, type PotProposal } from "@obsidion/sdk"
import { tokenDecimalsForNetwork } from "@obsidion/core/constants"
import type { SplitLinkStatus } from "@obsidion/core/types"
import {
  money,
  PotSignatureStore,
  sanitizePotName,
  useContactsDirectory,
  type PotSignatureRow,
  useBalance,
  PotStatusStore,
  potStatusSnapshot,
} from "@obsidion/front-core"
import {
  Icon,
  PrimaryGradientButton,
  RowChevron,
  ScreenNavBar,
  SettingsRow,
  TopNavIconButton,
} from "@obsidion/web-ds"
import { showReportableError } from "../../errors/errorModal"
import { getConfig } from "../../config/env"
import { useBack, useCopy } from "../../ui/hooks"
import { createLiveRefresher } from "./liveRefresh"
import { resolveMemberLabels } from "./memberLabels"
import {
  decodeSplitFragment,
  executedPotProposals,
  fundSplitLinkWeb,
  knownSplitSignatures,
  nudgePotProposal,
  ownPotKeyMatches,
  potHasCreditsToPush,
  potJoinedSlots,
  potJoinStore,
  potSavingsValue,
  pushPotCredits,
  runPotProposal,
  signPotProposals,
  splitLinkStatus,
  splitMemberIndex,
  syncPotJoin,
  WRONG_POT_KEY,
} from "./splitLink"
import { rememberLink } from "./linkRecords"
import { usePaylinkDeps } from "./usePaylinkDeps"
import { paylinkEscrowAddress } from "./potRoster"
import { getSipaDepositGateway } from "../deposit/sipaGateway"
import { potDepositTally, potMemberStealthSecret } from "./potDeposits"
import { currentPotAddress, potAddressKey, rememberPotAddress } from "./potAddress"
import { webStorage } from "../../platform/storage/WebStorageAdapter"
import { walletStorage } from "../../platform/storage/walletStorage"
import { accountLocalStorage } from "../../platform/storage/accountLocalStorage"
import { ProgressBar, usePotGroupTab, type PotRouteState } from "../group/groupPot"
import { potDateLabel, savingsRate } from "./NewPotForm"
import { useLiveSavingsApy } from "../savings/savingsGateway"
import { groupRoute } from "../group/groupManifest"
import {
  approvalsNeeded,
  describePotProposal,
  endingProposal,
  groupPotProposals,
  isApproved,
  livePotSavings,
  payoutAmounts,
  potAddedByMember,
  type PotFunds,
  type PotProposalGroup,
} from "./potProposals"
import {
  MemberRow,
  PotAddView,
  PotCloseView,
  PotPayView,
  PotProposalView,
  PotProposeView,
  PotRefundView,
  potLabel,
  Row,
  type PotComposer,
  type PotGroupTab,
  type PotView,
} from "./PotComposers"

export type { PotGroupTab } from "./PotComposers"

type Busy = "fund" | "sign" | "execute" | undefined

// Report contexts stay literal here: zkmoney-api exports only a static vocabulary.
const REPORT_CONTEXT: Record<Exclude<Busy, undefined>, string> = {
  fund: "paylink:split-fund",
  sign: "paylink:split-sign",
  execute: "paylink:split-execute",
}

type Screen = "home" | "add" | "propose" | PotComposer | { proposal: string }

const SCREEN_TITLE: Record<Exclude<Screen, "home" | "propose" | { proposal: string }>, string> = {
  add: "Add to the pot",
  pay: "Pay from the pot",
  close: "Pay out and close",
  refund: "Refund everyone",
}

/** Where the link renders: "app" = centered card inside the sidebar shell (/pots/pot),
 *  "link" = the shared /link#fragment surface in the onboarding card. Same logic, two hosts. */
type Host = "app" | "link"

/** Polling cadence while the tab is visible; store pushes and visibility changes refresh sooner. */
const LIVE_REFRESH_MS = 20_000
/** How long after the refund date a wallet waits before pushing slots, so the chain has passed it. */
const REFUND_DATE_MARGIN_S = 300n
const NUDGE_EVERY_MS = 60 * 60 * 1000

/** Money at the pot's addresses that no member's address accounts for. */
const ANONYMOUS = ["#8e8e99", "#5f5f6b"] as const

const declinedKey = (pot: string) => `webwallet.pot.declined.${pot.toLowerCase()}`
const nudgedKey = (hash: string) => `webwallet.pot.nudged.${hash.toLowerCase()}`

function readList(key: string): string[] {
  try {
    const parsed: unknown = JSON.parse(walletStorage.getItem(key) ?? "[]")
    return Array.isArray(parsed) ? (parsed as string[]) : []
  } catch {
    return []
  }
}

/** In-app pot route (/pots/pot#fragment) — the shell host around SplitLinkScreen. */
export function SplitPotScreen() {
  const location = useLocation()
  const fragment = location.hash.replace(/^#/, "")
  const state = (location.state ?? {}) as PotRouteState
  const params = useMemo(() => {
    try {
      return decodeSplitFragment(fragment)
    } catch {
      return null
    }
  }, [fragment])
  const groupTab = usePotGroupTab(params)
  return (
    <SplitLinkScreen
      fragment={fragment}
      host="app"
      {...(groupTab ? { groupTab } : {})}
      initialScreen={state.proposal ? { proposal: state.proposal } : state.potScreen}
    />
  )
}

/**
 * One pot, the same screen for every use: what it holds, who added it, and the proposals that
 * move it. Members only.
 */
export function SplitLinkScreen({
  fragment,
  host = "link",
  groupTab,
  initialScreen,
}: {
  fragment: string
  host?: Host
  groupTab?: PotGroupTab
  initialScreen?: Screen
}) {
  const navigate = useNavigate()
  const leave = useBack(host === "app" ? "/pots" : "/")
  const deps = usePaylinkDeps()
  const decimals = tokenDecimalsForNetwork(getConfig().network)
  const { contacts } = useContactsDirectory()
  const [screen, setScreen] = useState<Screen>(initialScreen ?? "home")
  const back = () => (screen === "home" ? leave() : setScreen("home"))

  const params = useMemo<PaylinkParams | null>(() => {
    try {
      return decodeSplitFragment(fragment)
    } catch {
      return null
    }
  }, [fragment])
  // Peer-supplied and unauthenticated, so it names the screen but proves nothing.
  const title = sanitizePotName(params?.name) ?? "Pot"

  // Members only: a link someone else's URL happens to reach is not "yours" to index.
  useEffect(() => {
    if (!params || !deps) return
    if (splitMemberIndex(params, deps.account.getAddress()) < 0) return
    rememberLink(accountLocalStorage, {
      fragment,
      flavor: "split",
      role: "opened",
      detail: `${params.members?.length ?? 0} members`,
      name: sanitizePotName(params.name),
    })
  }, [fragment, params, deps])

  const [status, setStatus] = useState<SplitLinkStatus>()
  const [signatureRows, setSignatureRows] = useState<PotSignatureRow[]>([])
  const [executed, setExecuted] = useState<Set<string>>(new Set())
  const [joined, setJoined] = useState<number[]>([])
  const [keyOk, setKeyOk] = useState<boolean>()
  const [savings, setSavings] = useState<{ value: bigint; apy?: number }>()
  const [potAddress, setPotAddress] = useState<string>()
  const [loadError, setLoadError] = useState<string>()
  const [busy, setBusy] = useState<Busy>()
  const [declined, setDeclined] = useState<string[]>([])
  const { walletBalance } = useBalance()
  const liveApy = useLiveSavingsApy()
  const [depositAddress, setDepositAddress] = useState<{ address: string; ready: boolean }>()
  const deriving = useRef(false)
  const { copied, copy } = useCopy()
  const [depositRecords, setDepositRecords] = useState(() => getSipaDepositGateway().records())
  useEffect(() => getSipaDepositGateway().subscribe(setDepositRecords), [])

  const memberIndex = deps && params ? splitMemberIndex(params, deps.account.getAddress()) : -1
  const memberCount = params?.members?.length ?? 0
  const everyoneJoined = memberCount > 0 && joined.length >= memberCount
  const open = !!status && !status.ended

  useEffect(() => {
    if (!params || memberIndex < 0) return
    void ownPotKeyMatches(params, memberIndex)
      .then(setKeyOk)
      .catch(() => setKeyOk(undefined))
    void paylinkEscrowAddress(fragment, params).then((a) => {
      setPotAddress(a.toString())
      setDeclined(readList(declinedKey(a.toString())))
    })
  }, [params, memberIndex, fragment])

  // A member's deposit address is offered once everyone has joined: the stored one while nothing
  // reached it, else a fresh derivation, announced in the background.
  useEffect(() => {
    if (!deps || !params || memberIndex < 0 || !open || !everyoneJoined || deriving.current) return
    let stale = false
    deriving.current = true
    void (async () => {
      try {
        const escrow = await paylinkEscrowAddress(fragment, params)
        const key = potAddressKey(getConfig().network, escrow.toString(), memberIndex)
        const stored = currentPotAddress(key, depositRecords)
        if (stored) {
          if (!stale)
            setDepositAddress((d) =>
              d?.address === stored ? d : { address: stored, ready: false },
            )
          return
        }
        const stealthSecret = potMemberStealthSecret(params.secret, deps.account.getAddress())
        const { address, published } = await getSipaDepositGateway().potDepositAddress(
          deps.wallet,
          deps.contractService,
          { escrow, stealthSecret, fragment, memberIndex },
        )
        await rememberPotAddress(key, address)
        if (!stale) setDepositAddress({ address, ready: false })
        void published
          .then(() =>
            setDepositAddress((d) => (d?.address === address ? { address, ready: true } : d)),
          )
          .catch((e) => showReportableError(e, "paylink:split-address"))
      } catch (e) {
        showReportableError(e, "paylink:split-address")
      } finally {
        deriving.current = false
      }
    })()
    return () => {
      stale = true
    }
  }, [deps, params, fragment, memberIndex, open, everyoneJoined, depositRecords])

  const refresh = useCallback(async () => {
    if (!deps || !params) return
    try {
      const [{ status }, known, joinedSlots] = await Promise.all([
        splitLinkStatus(deps, fragment),
        knownSplitSignatures(fragment),
        potJoinedSlots(fragment),
      ])
      const hashes = [...new Set(known.rows.map((r) => r.proposalHash.toLowerCase()))]
      setStatus(status)
      setSignatureRows(known.rows)
      setJoined(joinedSlots)
      setLoadError(undefined)
      void executedPotProposals(deps, fragment, hashes)
        .then(setExecuted)
        .catch(() => undefined)
      void potSavingsValue(status.savingsShares)
        .then(setSavings)
        .catch(() => undefined)
      void syncPotJoin(deps, fragment).catch((e) => console.warn("[pots] join sync failed", e))
      // The bell diffs these reads; the screen's are the freshest.
      void paylinkEscrowAddress(fragment, params).then((escrow) =>
        PotStatusStore.get(webStorage).put(
          escrow.toString(),
          potStatusSnapshot({ fragment, name: sanitizePotName(params.name) }, status),
        ),
      )
    } catch (e) {
      setLoadError(e instanceof Error ? e.message : String(e))
    }
  }, [deps, params, fragment])

  // Live: poll while visible, refresh on return to the tab, on every signature and every join.
  useEffect(() => {
    if (!deps || !params) return
    const live = createLiveRefresher({
      refresh,
      intervalMs: LIVE_REFRESH_MS,
      isVisible: () => document.visibilityState === "visible",
      onVisibilityChange: (listener) => {
        document.addEventListener("visibilitychange", listener)
        return () => document.removeEventListener("visibilitychange", listener)
      },
      subscribe: [
        (listener) => PotSignatureStore.get(webStorage).subscribe(listener),
        (listener) => potJoinStore().subscribe(listener),
      ],
    })
    live.start()
    live.trigger()
    return () => live.stop()
  }, [refresh, deps, params])

  // Payouts are pushed, never claimed: any member's wallet that sees credits left pays them out.
  const pushTried = useRef(0)
  useEffect(() => {
    if (!deps || !status || busy) return
    const now = BigInt(Math.floor(Date.now() / 1000))
    if (!potHasCreditsToPush(status, now - REFUND_DATE_MARGIN_S, params?.potGoal)) return
    if (Date.now() - pushTried.current < LIVE_REFRESH_MS * 3) return
    pushTried.current = Date.now()
    void pushPotCredits(deps, fragment, { afterRefundDate: !status.ended })
      .then(() => refresh())
      .catch((e) => console.warn("[pots] payout push failed", e))
  }, [deps, params, status, busy, fragment, refresh])

  if (!getConfig().splitLinksEnabled) {
    return (
      <Shell host={host} title={title} onBack={leave}>
        <span className="ww-pot-hint" style={{ marginTop: 24 }}>
          Pots aren't enabled in this build.
        </span>
      </Shell>
    )
  }
  if (!params) {
    return (
      <Shell host={host} title={title} onBack={leave}>
        <span style={{ color: "var(--accent-pink)", fontSize: 14, marginTop: 24 }}>
          This link couldn't be read.
        </span>
      </Shell>
    )
  }
  // A pot reaches its members through their contact chat, so the only pre-auth state is a locked
  // wallet: hand off to /enter and return here through `state.next`. The in-app host sits behind
  // the unlock gate already — there, missing deps just means the asset layer is still connecting.
  if (!deps) {
    if (host === "app") {
      return (
        <Shell host={host} title={title} onBack={leave}>
          <span className="ww-pot-hint" style={{ marginTop: 24 }}>
            Loading…
          </span>
        </Shell>
      )
    }
    return (
      <Shell host={host} title={title} onBack={leave}>
        <div className="ww-pot-hero">
          <span className="ww-pot-hero__label">Open your wallet to see this pot.</span>
        </div>
        <div style={{ marginTop: 24 }}>
          <PrimaryGradientButton
            title="Open wallet"
            onClick={() => navigate("/enter", { state: { next: `/link#${fragment}` } })}
          />
        </div>
      </Shell>
    )
  }
  const meIdx = memberIndex
  // Member-only: the link arrives through each member's chat, so a non-member holding the URL
  // gets a closed door, not a view of the pot.
  if (meIdx < 0) {
    return (
      <Shell host={host} title={title} onBack={leave}>
        <span className="ww-pot-hint" style={{ marginTop: 24 }}>
          This pot isn't shared with your wallet.
        </span>
      </Shell>
    )
  }
  if (!status) {
    return (
      <Shell host={host} title={title} onBack={leave}>
        <span className="ww-pot-hint" style={{ marginTop: 24 }}>
          {loadError ? `Couldn't load this pot: ${loadError}` : "Loading…"}
        </span>
      </Shell>
    )
  }

  const members = params.members!
  const me = deps.account.getAddress().toString()
  const labels = resolveMemberLabels(params, contacts, me)
  const who = (idx: number) => labels[idx]?.label ?? `#${idx}`
  const whoAddress = (address: string) => {
    const idx = members.findIndex((m) => m.toString().toLowerCase() === address.toLowerCase())
    return idx >= 0 ? who(idx) : `${address.slice(0, 6)}…${address.slice(-4)}`
  }
  const fmt = (v: bigint) => money(v, decimals)
  const figure = (v: bigint) => money(v, decimals, { cents: true })
  const seed = (idx: number) => params.memberTags?.[idx] ?? who(idx)
  const creatorOnly = status.mode === "creator-only"
  const need = approvalsNeeded(status.mode, status.threshold)

  const contributed = members.map((_, i) =>
    status.contributions.filter((c) => c.memberIndex === i).reduce((acc, c) => acc + c.amount, 0n),
  )
  const tally = potDepositTally(depositRecords, fragment, members.length, decimals)
  const byAddress = members.map((_, i) => tally.byMember[i] ?? 0n)
  const matched = byAddress.reduce((a, b) => a + b, 0n)
  const outside = status.held > status.potTotal ? status.held - status.potTotal : 0n
  const unmatched = outside > matched ? outside - matched : 0n
  const pending = status.pendingPayouts.reduce((a, p) => a + p.amount, 0n)
  const funds: PotFunds = {
    cash: status.held,
    savings: savings?.value ?? 0n,
    pending,
    slots: status.slots,
  }

  const groups = groupPotProposals(signatureRows, members.length)
  const savingsAvailable = BigInt(status.savingsToken || "0") !== 0n
  const savingsOn =
    savingsAvailable &&
    livePotSavings(params.potSavings ?? true, groups, status.mode, status.threshold)
  const nowSec = Date.now() / 1000
  const openGroups = groups.filter(
    (g) =>
      !executed.has(g.hash) &&
      Number(g.proposal.validUntil) > nowSec &&
      !declined.includes(g.hash) &&
      g.proposal.action !== "savings-setting",
  )
  const signaturesOf = (g: PotProposalGroup) =>
    g.rows.map((r) => ({ memberIndex: r.memberIndex, signature: r.signature }))

  const locked =
    keyOk === false
      ? WRONG_POT_KEY
      : !everyoneJoined
      ? "Opens on its own when everyone has joined."
      : null

  const view: PotView = {
    params,
    status,
    meIdx,
    memberCount: members.length,
    who,
    seed,
    whoAddress,
    fmt,
    figure,
    decimals,
    funds,
    ...(params.potGoal ? { goal: params.potGoal } : {}),
    contributed: potAddedByMember(contributed, byAddress),
    added: potAddedByMember(status.slots, byAddress),
    byAddress,
    need,
    creatorOnly,
    ...(groupTab ? { groupTab } : {}),
    savingsAvailable,
    savingsOn,
    busy,
  }

  const act = async (kind: Exclude<Busy, undefined>, fn: () => Promise<unknown>) => {
    setBusy(kind)
    try {
      await fn()
      await refresh()
      return true
    } catch (e) {
      showReportableError(e, REPORT_CONTEXT[kind])
      return false
    } finally {
      setBusy(undefined)
    }
  }

  /** Run `group` when this wallet's signature completes it. */
  const runIfApproved = async (group: PotProposalGroup, mine?: PotSignatureRow) => {
    const rows = mine ? [...group.rows.filter((r) => r.memberIndex !== meIdx), mine] : group.rows
    const signers = [...new Set(rows.map((r) => r.memberIndex))]
    if (!isApproved(signers, status.mode, status.threshold)) return
    if (group.proposal.action === "savings-setting") return
    setBusy("execute")
    await run(
      group.proposal,
      rows.map((r) => ({ memberIndex: r.memberIndex, signature: r.signature })),
    )
  }

  /** Run a proposal; a payout that settles the group's tab then records it. */
  const run = async (proposal: PotProposal, signatures: PotMemberSignature[]) => {
    const result = await runPotProposal(deps, fragment, proposal, signatures)
    if (proposal.settles) groupTab?.onPayout?.(proposal, result.txHash)
  }

  const propose = (proposals: PotProposal[]) =>
    act("sign", async () => {
      const { signed } = await signPotProposals(deps, fragment, proposals)
      setScreen("home")
      for (const row of signed) {
        const group: PotProposalGroup = {
          hash: row.proposalHash.toLowerCase(),
          proposal: proposals[signed.indexOf(row)]!,
          signers: [meIdx],
          rows: [row],
          proposer: meIdx,
          proposedAt: row.receivedAt,
        }
        await runIfApproved(group)
      }
    })

  const approve = (group: PotProposalGroup) =>
    act("sign", async () => {
      const { signed } = await signPotProposals(deps, fragment, [group.proposal])
      await runIfApproved(group, signed[0])
      setScreen("home")
    })

  const decline = (group: PotProposalGroup) => {
    if (!potAddress) return
    const next = [...new Set([...declined, group.hash])]
    walletStorage.setItem(declinedKey(potAddress), JSON.stringify(next))
    setDeclined(next)
    setScreen("home")
  }

  const nudgedAt = (hash: string) => Number(walletStorage.getItem(nudgedKey(hash)) ?? 0)
  const nudge = (group: PotProposalGroup) => {
    const mine = group.rows.find((r) => r.memberIndex === meIdx)
    if (!mine) return
    walletStorage.setItem(nudgedKey(group.hash), String(Date.now()))
    void act("sign", () => nudgePotProposal(deps, fragment, mine))
  }

  const held = status.held + (savings?.value ?? 0n)
  const goal = params.potGoal
  const goalLine = goal
    ? `${held >= goal ? "Goal reached · " : ""}${fmt(held)} of ${fmt(goal)}${
        params.potDate ? ` by ${potDateLabel(params.potDate)}` : ""
      }`
    : undefined

  // ── Sub-screens ──
  if (screen !== "home") {
    const proposalHash = typeof screen === "object" ? screen.proposal : undefined
    const group = proposalHash ? groups.find((g) => g.hash === proposalHash) : undefined
    return (
      <Shell
        host={host}
        title={
          proposalHash
            ? "Proposal"
            : screen === "propose"
            ? potLabel(view)
            : SCREEN_TITLE[screen as keyof typeof SCREEN_TITLE]
        }
        onBack={back}
      >
        {screen === "add" && (
          <span className="ww-pot-hint" style={{ textAlign: "center", fontSize: 13 }}>
            {[
              title,
              goal ? `${fmt(held)} of ${fmt(goal)}` : `${fmt(held)} in the pot`,
              savingsOn ? "goes straight into savings" : undefined,
            ]
              .filter(Boolean)
              .join(" · ")}
          </span>
        )}
        {locked && screen !== "add" && !group ? (
          <span className="ww-pot-hint" style={{ marginTop: 24 }}>
            {locked}
          </span>
        ) : screen === "add" ? (
          locked ? (
            <span className="ww-pot-hint" style={{ marginTop: 24 }}>
              {locked}
            </span>
          ) : (
            <PotAddView
              view={view}
              walletBalance={walletBalance}
              depositAddress={depositAddress}
              copied={copied}
              onCopy={(a) => void copy(a)}
              onAdd={(amount) =>
                void act("fund", async () => {
                  await fundSplitLinkWeb(deps, params, amount)
                  setScreen("home")
                })
              }
            />
          )
        ) : screen === "propose" ? (
          <PotProposeView view={view} onPick={setScreen} />
        ) : screen === "pay" ? (
          <PotPayView view={view} onPropose={(p) => void propose([p])} />
        ) : screen === "close" ? (
          <PotCloseView view={view} onPropose={(p) => void propose([p])} />
        ) : screen === "refund" ? (
          <PotRefundView view={view} onPropose={(p) => void propose([p])} />
        ) : group ? (
          <PotProposalView
            view={{ ...view, busy: locked ? "locked" : busy }}
            group={group}
            approved={isApproved(group.signers, status.mode, status.threshold)}
            canNudge={Date.now() - nudgedAt(group.hash) > NUDGE_EVERY_MS}
            onApprove={() => void approve(group)}
            onRun={() =>
              void act("execute", () => run(group.proposal, signaturesOf(group))).then(
                (ok) => ok && setScreen("home"),
              )
            }
            onDecline={() => decline(group)}
            onNudge={() => nudge(group)}
          />
        ) : (
          <span className="ww-pot-hint" style={{ marginTop: 24 }}>
            This proposal is no longer open.
          </span>
        )}
      </Shell>
    )
  }

  // ── Ended ──
  if (status.ended) {
    const amounts = payoutAmounts(status, groups, executed)
    const ending = endingProposal(status.ended, groups, executed)
    const stillPending = (i: number) => status.pendingPayouts.some((p) => p.memberIndex === i)
    const late = status.held > pending ? status.held - pending : 0n
    const mine = amounts[meIdx] ?? 0n
    const paidTotal = amounts.reduce((a, b) => a + b, 0n)
    const groupId = params.potGroupId
    // Everyone else first, then "you".
    const approvers = ending
      ? [
          ...ending.signers.filter((i) => i !== meIdx).map(who),
          ...(ending.signers.includes(meIdx) ? ["you"] : []),
        ]
      : []
    return (
      <Shell host={host} title={potLabel(view)} onBack={leave}>
        <div className="ww-pot-hero ww-group-hero" style={{ alignItems: "center", paddingTop: 8 }}>
          <span className="ww-group-done" style={{ margin: "0 0 12px" }}>
            <Icon name="check" size={32} color="var(--accent-green)" />
          </span>
          <span className="ww-pot-hero__sub" style={{ fontSize: 13 }}>
            The {params.name ? potLabel(view) : "pot"}{" "}
            {status.ended === "closed" ? "paid out" : "refunded everyone"}
          </span>
          <span className="ww-pot-hero__amount">{figure(mine > 0n ? mine : paidTotal)}</span>
          <span className="ww-pot-hero__sub" style={{ fontSize: 13 }}>
            {mine === 0n
              ? "went to members"
              : stillPending(meIdx)
              ? "is on its way to your balance"
              : "is in your balance"}
          </span>
        </div>
        <div className="ww-pay__summary" style={{ marginTop: 16 }}>
          {members.map((_, i) => (
            <MemberRow
              key={i}
              seed={seed(i)}
              label={who(i)}
              trailing={
                <span className="ww-pot-row__amount">
                  {figure(amounts[i] ?? 0n)}
                  {stillPending(i) ? " · sending" : ""}
                </span>
              }
            />
          ))}
          {ending && (
            <div style={{ borderTop: "1px solid var(--border-hairline)", paddingTop: 12 }}>
              <Row label="Approved by" value={approvers.join(", ")} plain />
              {ending.proposal.settles && (
                <Row label="Group tab" value="Settled in the payout" tone="green" />
              )}
            </div>
          )}
        </div>
        {late > 0n && (
          <span className="ww-pot-hint" style={{ display: "block", marginTop: 12 }}>
            {fmt(late)} arrived after the pot closed.
          </span>
        )}
        <div className="ww-pot-foot">
          <PrimaryGradientButton
            title={groupId ? "Back to the group" : "Done"}
            onClick={() => (groupId ? navigate(groupRoute(groupId)) : leave())}
          />
        </div>
      </Shell>
    )
  }

  // ── Open ──
  const percent = goal && goal > 0n ? Number((held * 100n) / goal) : 0
  const pastRefundDate =
    status.expiresAt > 0n &&
    BigInt(Math.floor(nowSec)) > status.expiresAt &&
    !(goal && status.held >= goal)
  const savedIn = groups
    .filter((g) => g.proposal.action === "savings-in" && executed.has(g.hash))
    .reduce((a, g) => a + (g.proposal.savings?.amount ?? 0n), 0n)
  const earned = savings && savedIn > 0n && savings.value > savedIn ? savings.value - savedIn : 0n
  const rate = savingsRate(savings?.apy ?? (liveApy.settled ? liveApy.apy : undefined))
  const addedBy = members.map((_, i) => contributed[i]! + byAddress[i]!)
  const adders = addedBy.filter((a) => a > 0n).length
  const decides = creatorOnly
    ? meIdx === 0
      ? "Only you need to approve."
      : `Only ${who(0)} needs to approve.`
    : `${need} of ${members.length} need to approve.`
  const share = () => {
    const url = `${location.origin}/link#${fragment}`
    if (navigator.share) void navigator.share({ title, url }).catch(() => undefined)
    else void copy(url)
  }

  return (
    <Shell
      host={host}
      title={title}
      onBack={leave}
      trailing={<TopNavIconButton icon="upload-line" ariaLabel="Share pot link" onClick={share} />}
    >
      <div className="ww-pot-hero ww-group-hero" style={{ paddingTop: 8 }}>
        <span className="ww-pot-hero__label">In the pot</span>
        <span className="ww-pot-hero__amount">{figure(held)}</span>
        {goalLine && (
          <span className="ww-pot-hero__sub" data-tone={goal && held >= goal ? "green" : undefined}>
            {goalLine}
          </span>
        )}
        {savingsOn && (
          <span className="ww-pot-hero__sub">
            {earned > 0n
              ? `Earned +${fmt(earned)} in savings`
              : rate
              ? `Earning ${rate}`
              : "Savings on"}
          </span>
        )}
        {pastRefundDate && (
          <span className="ww-pot-hero__sub">
            The refund date has passed. Everyone gets back what they added.
          </span>
        )}
      </div>
      {goal && <ProgressBar percent={percent} />}
      {copied && (
        <span className="ww-pot-hint" style={{ textAlign: "center", marginTop: 8 }}>
          Link copied. Share it only with members.
        </span>
      )}

      {locked && (
        <span
          className="ww-pot-hint"
          data-tone={keyOk === false ? "pink" : undefined}
          style={{ display: "block", marginTop: 12, textAlign: "center" }}
        >
          {locked}
        </span>
      )}
      <div className="ww-group-pot__buttons" style={{ marginTop: 16 }}>
        <PrimaryGradientButton
          title="Add to the pot"
          isDisabled={!!locked || !!busy}
          onClick={() => setScreen("add")}
        />
        <PrimaryGradientButton
          title="Propose"
          buttonStyle="dark"
          isDisabled={!!locked || !!busy}
          onClick={() => setScreen("propose")}
        />
      </div>
      {busy && (
        <span
          className="ww-pot-hint"
          style={{ display: "block", marginTop: 8, textAlign: "center" }}
        >
          {busy === "execute" ? "Running it. This can take a minute." : "Working…"}
        </span>
      )}

      {openGroups.length > 0 && (
        <div style={{ marginTop: 16 }}>
          <div className="ww-pot-label">
            <span className="ww-pot-hero__label">Waiting for approval</span>
          </div>
          {openGroups.map((g) => {
            const counted = creatorOnly ? (g.signers.includes(0) ? 1 : 0) : g.signers.length
            return (
              <SettingsRow
                key={g.hash}
                label={describePotProposal(g.proposal, whoAddress, fmt)}
                labelSize={14}
                description={`${who(g.proposer)} · ${Math.min(counted, need)} of ${need}`}
                onClick={() => setScreen({ proposal: g.hash })}
                trailing={
                  <span className="ww-pot-row__status">
                    {g.signers.includes(meIdx) ? "" : <span className="ww-pot-badge">!</span>}
                    <RowChevron />
                  </span>
                }
              />
            )
          })}
        </div>
      )}

      <div style={{ marginTop: 16 }}>
        <div className="ww-pot-label">
          <span className="ww-pot-hero__label">
            Who added{adders > 0 ? ` · ${adders} ${adders === 1 ? "person" : "people"}` : ""}
          </span>
        </div>
        <div className="ww-pay__summary">
          {members.map((_, i) => {
            const amount = addedBy[i]!
            const onTheWay = tally.inFlight[i]
            const value = !joined.includes(i)
              ? "Waiting to join"
              : amount > 0n
              ? figure(amount) + (onTheWay ? ` · ${fmt(onTheWay)} on the way` : "")
              : onTheWay
              ? `${fmt(onTheWay)} on the way`
              : "Nothing yet"
            return (
              <MemberRow
                key={i}
                seed={seed(i)}
                label={who(i)}
                trailing={
                  <span className={amount > 0n ? "ww-pot-row__amount" : "ww-pot-row__status"}>
                    {value}
                  </span>
                }
              />
            )
          })}
          {unmatched > 0n && (
            <MemberRow
              seed="?"
              label="Anonymous"
              colors={ANONYMOUS}
              trailing={<span className="ww-pot-row__amount">{figure(unmatched)}</span>}
            />
          )}
        </div>
      </div>

      {groupTab?.onOpenChat && (
        <div style={{ marginTop: 16 }}>
          <SettingsRow
            label="Open chat"
            labelSize={14}
            onClick={groupTab.onOpenChat}
            trailing={<RowChevron />}
          />
        </div>
      )}
      <div className="ww-pot-foot">
        <span className="ww-pot-hint" style={{ textAlign: "center" }}>
          {decides} Pay out, pay someone or refund from Propose.
        </span>
      </div>
    </Shell>
  )
}

function Shell({
  host,
  title,
  subtitle,
  trailing,
  onBack,
  children,
}: {
  host: Host
  title: string
  subtitle?: string
  trailing?: React.ReactNode
  onBack: () => void
  children: React.ReactNode
}) {
  const inner = (
    <>
      <ScreenNavBar
        title={title}
        subtitle={subtitle}
        leadingIcon="back"
        onLeading={onBack}
        trailing={trailing}
      />
      {children}
    </>
  )
  if (host === "app") {
    return (
      <div className="ww-pot-page">
        <section className="ww-pot-card ww-pot-card--fill">{inner}</section>
      </div>
    )
  }
  return <div className="ww-flow">{inner}</div>
}
