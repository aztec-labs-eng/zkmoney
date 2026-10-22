import { useCallback, useEffect, useMemo, useRef, useState } from "react"
import { useLocation, useNavigate } from "react-router-dom"
import { AztecAddress } from "@aztec/stdlib/aztec-address"
import {
  newPotProposal,
  POT_MAX_CREDITS,
  type PaylinkParams,
  type PotMemberSignature,
  type PotOutLeg,
  type PotProposal,
} from "@obsidion/sdk"
import { tokenDecimalsForNetwork } from "@obsidion/core/constants"
import type { SplitLinkStatus } from "@obsidion/core/types"
import {
  isSavingsMovePending,
  money,
  parseEscrowAmount,
  POT_OUT_STALE,
  PotOutRefusedError,
  PotSignatureStore,
  potPushReason,
  sanitizePotName,
  useCachedRecords,
  useContactsDirectory,
  type PotSignatureRow,
  type SavingsPrice,
  useBalance,
  PotStatusStore,
  potStatusSnapshot,
} from "@obsidion/front-core"
import {
  GlassCircleButton,
  Icon,
  PrimaryGradientButton,
  RowChevron,
  ScreenNavBar,
  SettingsRow,
  SheetDragHandle,
  TopNavIconButton,
} from "@obsidion/web-ds"
import { showReportableError } from "../../errors/errorModal"
import { runUserFlow } from "../provingGate"
import { SavingsQuoteChangedError } from "../savings/quoteChanged"
import { getConfig } from "../../config/env"
import { useBack, useCopy } from "../../ui/hooks"
import { Modal } from "../../ui/Modal"
import { createLiveRefresher } from "./liveRefresh"
import { resolveMemberLabels } from "./memberLabels"
import {
  decodeSplitFragment,
  executedPotProposals,
  fundSplitLinkWeb,
  knownSplitSignatures,
  nudgePotProposal,
  ownPotKeyMatches,
  potGoalCheck,
  potHasCreditsToPush,
  potJoinedSlots,
  potJoinStore,
  refundEveryone,
  runPotProposal,
  sendPotPayouts,
  signPotProposals,
  splitLinkStatus,
  splitMemberIndex,
  syncPotJoin,
  WRONG_POT_KEY,
} from "./splitLink"
import { hideLink, rememberLink } from "./linkRecords"
import { usePaylinkDeps } from "./usePaylinkDeps"
import { stashPotLink } from "./claimStash"
import { PotChipInView } from "./PotChipInView"
import { POT_CARD_PATH } from "./potCardPath"
import { paylinkEscrowAddress } from "./potRoster"
import { getSipaDepositGateway } from "../deposit/sipaGateway"
import { potBalanceOf } from "./potBalanceView"
import { potDepositTally, potMemberStealthSecret } from "./potDeposits"
import { currentPotAddress, potAddressKey, rememberPotAddress } from "./potAddress"
import { webStorage } from "../../platform/storage/WebStorageAdapter"
import { walletStorage } from "../../platform/storage/walletStorage"
import { accountLocalStorage } from "../../platform/storage/accountLocalStorage"
import { MessagingBanner } from "../../platform/xmtp/MessagingBanner"
import { ProgressBar, usePotGroupTab, type PotRouteState } from "../group/groupPot"
import { useUndelivered } from "../group/messageOutbox"
import { potDateLabel, savingsRate } from "./NewPotForm"
import { potSavingsPosition, PotTickingFigure } from "./potSavingsEstimate"
import { getSavingsMoveStore } from "../savings/savingsMoveStore"
import { groupRoute } from "../group/groupManifest"
import {
  approvalsNeeded,
  describePotProposal,
  endingProposal,
  groupPotProposals,
  isApproved,
  payoutAmounts,
  POT_MOVE_ETA,
  type PotFunds,
  type PotProposalGroup,
} from "./potProposals"
import {
  addToSavingPot,
  buildPotPayment,
  potAddQuote,
  potEarned,
  potGrossUp,
  potOutProblem,
  potPendingArrivals,
  potSaves,
  potShares,
  potSharePrice,
  potSkyAddressFunded,
  potSkyDepositAddress,
  potValue,
  potVersionGate,
  repricePotPayment,
  usePotPendingArrivals,
} from "./potSavingsSync"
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
/** How long after the refund date "Refund everyone" shows, so the chain's clock has passed it. */
const REFUND_DATE_MARGIN_S = 300n
const NUDGE_EVERY_MS = 60 * 60 * 1000

/** Money at the pot's addresses that no member's address accounts for. */
const ANONYMOUS = ["#8e8e99", "#5f5f6b"] as const

const addFee = (amount: bigint) => potAddQuote(amount).then((q) => q.fee)
const paymentFee = (dai: bigint) => potGrossUp(dai).then((r) => r.fee)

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
  const undelivered = useUndelivered()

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
  const [price, setPrice] = useState<SavingsPrice>()
  const [versionProblem, setVersionProblem] = useState<string | null>()
  const [addressProblem, setAddressProblem] = useState<string>()
  const [requoted, setRequoted] = useState<{ atomic: bigint; fee: bigint; message: string }>()
  const [potAddress, setPotAddress] = useState<string>()
  const [loadError, setLoadError] = useState<string>()
  const [busy, setBusy] = useState<Busy>()
  const [declined, setDeclined] = useState<string[]>([])
  const { walletBalance } = useBalance()
  const [depositAddress, setDepositAddress] = useState<{
    address: string
    ready: boolean
    minimum?: bigint
  }>()
  const deriving = useRef(false)
  const shownAddress = useRef(depositAddress)
  shownAddress.current = depositAddress
  const [sendingPayouts, setSendingPayouts] = useState(false)
  const [removing, setRemoving] = useState(false)
  const { copied, copy } = useCopy()
  const [depositRecords, setDepositRecords] = useState(() => getSipaDepositGateway().records())
  useEffect(() => getSipaDepositGateway().subscribe(setDepositRecords), [])

  const memberIndex = deps && params ? splitMemberIndex(params, deps.account.getAddress()) : -1
  // A signed-in non-member chips in from a sheet over Home, with the wallet's balance and the bell.
  const toHome = host === "link" && !!deps && !!params?.potOpen && memberIndex < 0
  useEffect(() => {
    if (!toHome) return
    stashPotLink(fragment)
    navigate("/", { replace: true })
  }, [toHome, fragment, navigate])
  const memberCount = params?.members?.length ?? 0
  const everyoneJoined = memberCount > 0 && joined.length >= memberCount
  const open = !!status && !status.ended
  const saves = !!params && potSaves(params)
  const arrivals = usePotPendingArrivals(saves ? potAddress : undefined)
  const { records: savingsMoves } = useCachedRecords(useMemo(getSavingsMoveStore, []))

  useEffect(() => {
    if (!params) return
    void potVersionGate(params)
      .then(setVersionProblem)
      .catch(() => setVersionProblem(undefined))
  }, [params])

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
    if (!deps || !params || saves || memberIndex < 0 || !open || !everyoneJoined) return
    if (deriving.current) return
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
  }, [deps, params, saves, fragment, memberIndex, open, everyoneJoined, depositRecords])

  // In a pot that saves the address is a Sky escrow, shown once its run is broadcast.
  useEffect(() => {
    if (!deps || !params || !saves || memberIndex < 0 || !open || !everyoneJoined) return
    if (deriving.current || versionProblem !== null || depositAddress) return
    deriving.current = true
    void potSkyDepositAddress(deps, fragment)
      .then(async ({ address, minimum, published }) => {
        await published
        setAddressProblem(undefined)
        setDepositAddress((d) =>
          d?.address === address && d.minimum === minimum ? d : { address, ready: true, minimum },
        )
      })
      .catch((e: unknown) => setAddressProblem(e instanceof Error ? e.message : String(e)))
      .finally(() => {
        deriving.current = false
      })
  }, [
    deps,
    params,
    saves,
    fragment,
    memberIndex,
    open,
    everyoneJoined,
    versionProblem,
    depositAddress,
  ])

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
      const executed = executedPotProposals(deps, fragment, hashes)
      void executed.then(setExecuted).catch(() => undefined)
      if (potSaves(params)) {
        void potSharePrice()
          .then((next) =>
            setPrice((prev) =>
              prev?.sharePrice === next.sharePrice && prev.apy === next.apy ? prev : next,
            ),
          )
          .catch(() => undefined)
      }
      void syncPotJoin(deps, fragment).catch((e) => console.warn("[pots] join sync failed", e))
      // The bell diffs these reads; the screen's are the freshest.
      void Promise.all([paylinkEscrowAddress(fragment, params), executed.catch(() => undefined)])
        .then(([escrow, ran]) => {
          const { perMember } = potBalanceOf({
            status,
            fragment,
            decimals,
            ...(potSaves(params)
              ? { arrivals: potPendingArrivals(escrow.toString()) }
              : { records: getSipaDepositGateway().records() }),
          })
          return PotStatusStore.get(webStorage).put(
            escrow.toString(),
            potStatusSnapshot(
              { fragment, name: sanitizePotName(params.name) },
              status,
              Date.now(),
              perMember,
              ran,
            ),
          )
        })
        .catch((e) => console.warn("[pots] status snapshot failed", e))
      // Each deposit gets a fresh address: once DAI reaches the shown one, the next is made.
      const shown = shownAddress.current
      if (potSaves(params) && shown?.ready) {
        void potSkyAddressFunded(deps, fragment, shown.address)
          .then((funded) => {
            if (funded) setDepositAddress((d) => (d?.address === shown.address ? undefined : d))
          })
          .catch(() => undefined)
      }
    } catch (e) {
      setLoadError(e instanceof Error ? e.message : String(e))
    }
  }, [deps, params, fragment, decimals])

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

  // A burn is checked as its proposal opens, so a refusal shows before anyone approves.
  const openHash = typeof screen === "object" ? screen.proposal : undefined
  const [outCheck, setOutCheck] = useState<{ hash: string; problem: string | null }>()
  useEffect(() => {
    if (!deps || !params || !potAddress || !openHash || outCheck?.hash === openHash) return
    const out = groupPotProposals(signatureRows, memberCount).find((g) => g.hash === openHash)
      ?.proposal.out
    if (!out) return
    let live = true
    potOutProblem(deps.wallet, params, AztecAddress.fromStringUnsafe(potAddress), out)
      .then((problem) => live && setOutCheck({ hash: openHash, problem }))
      .catch(() => undefined)
    return () => {
      live = false
    }
  }, [deps, params, potAddress, openHash, outCheck, signatureRows, memberCount])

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
  // A pot open to its link shows its numbers and owners to anyone, and takes a chip-in.
  const openToLink = !!params.potOpen
  const signIn = () => navigate("/enter", { state: { next: `/link#${fragment}` } })
  if (!deps && openToLink && host !== "app") {
    return (
      <Shell host={host} title={title} onBack={leave}>
        <PotChipInView params={params} fragment={fragment} onSignIn={signIn} />
      </Shell>
    )
  }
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
          <PrimaryGradientButton title="Open wallet" onClick={signIn} />
        </div>
      </Shell>
    )
  }
  const meIdx = memberIndex
  // Member-only: the link arrives through each member's chat, so a non-member holding the URL
  // gets a closed door, not a view of the pot.
  if (meIdx < 0 && openToLink) {
    if (toHome) return null
    return (
      <Shell host={host} title={title} onBack={leave}>
        <PotChipInView params={params} fragment={fragment} deps={deps} onSignIn={signIn} />
      </Shell>
    )
  }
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
  const sharePrice = saves ? price?.sharePrice : undefined
  const toDai = (shares: bigint) => potValue(shares, sharePrice)
  const toShares = (dai: bigint) => potShares(dai, sharePrice)
  const fmtDai = (v: bigint) => money(v, decimals)
  const figureDai = (v: bigint) => money(v, decimals, { cents: true })
  // Pot amounts: shares in a pot that saves, shown at their DAI value.
  const fmt = (v: bigint) => fmtDai(toDai(v))
  const figure = (v: bigint) => figureDai(toDai(v))
  const seed = (idx: number) => params.memberTags?.[idx] ?? who(idx)
  const creatorOnly = status.mode === "creator-only"
  const need = approvalsNeeded(status.mode, status.threshold)

  // Every add shows as soon as it is seen: a pot that saves from its arrival scan, a DAI pot from
  // its deposits by address. A run counts them on chain.
  const balance = potBalanceOf({
    status,
    fragment,
    decimals,
    ...(saves ? { arrivals } : { records: depositRecords }),
  })
  // A DAI pot's claimed deposits by address: in its balance, in no slot, so a refund pays them as extras.
  const byAddress = saves
    ? members.map(() => 0n)
    : potDepositTally(depositRecords, fragment, members.length, decimals).byMember
  const contributed = members.map(
    (_, i) =>
      status.contributions
        .filter((c) => c.memberIndex === i)
        .reduce((acc, c) => acc + c.amount, 0n) + balance.uncounted[i]!,
  )
  const pending = status.pendingPayouts.reduce((a, p) => a + p.amount, 0n)
  const funds: PotFunds = {
    spendable: balance.spendable,
    pending,
    slots: status.slots,
    credits: arrivals
      .filter((a) => a.parked)
      .slice(0, POT_MAX_CREDITS)
      .map(({ memberIndex, leafIndex, amount }) => ({ memberIndex, leafIndex, amount })),
    actions: status.approvedActions,
  }
  const myAdds = savingsMoves.filter(
    (m) => m.pot?.address.toLowerCase() === potAddress?.toLowerCase() && isSavingsMovePending(m),
  )
  const adding = myAdds.reduce((a, m) => a + BigInt(m.net ?? m.amount), 0n)

  const groups = groupPotProposals(signatureRows, members.length)
  const nowSec = Date.now() / 1000
  const openGroups = groups.filter(
    (g) =>
      !executed.has(g.hash) && Number(g.proposal.validUntil) > nowSec && !declined.includes(g.hash),
  )
  const signaturesOf = (g: PotProposalGroup) =>
    g.rows.map((r) => ({ memberIndex: r.memberIndex, signature: r.signature }))

  const locked = versionProblem
    ? versionProblem
    : keyOk === false
    ? WRONG_POT_KEY
    : !everyoneJoined
    ? "Opens on its own when everyone has joined."
    : saves && !price
    ? "Loading…"
    : null

  const earned =
    saves && price && potAddress ? potEarned(potAddress, status.held, price.sharePrice) : 0n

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
    contributed,
    added: balance.perMember,
    byAddress,
    unattributed: balance.unattributed,
    need,
    creatorOnly,
    ...(groupTab ? { groupTab } : {}),
    saves,
    toShares,
    toDai,
    fmtDai,
    earned,
    ...(saves && potAddress
      ? {
          buildPayment: async (to, dai) => {
            const built = await buildPotPayment(
              params,
              AztecAddress.fromStringUnsafe(potAddress),
              to,
              dai,
            )
            await assertOutOk(built.out)
            return built
          },
          paymentFee,
        }
      : {}),
    busy,
  }

  const act = async (kind: Exclude<Busy, undefined>, fn: () => Promise<unknown>) => {
    setBusy(kind)
    try {
      await fn()
      await refresh()
      return true
    } catch (e) {
      if (e instanceof PotOutRefusedError && openHash) {
        setOutCheck({ hash: openHash, problem: e.problem })
      } else showReportableError(e, REPORT_CONTEXT[kind])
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
    setBusy("execute")
    await run(
      group.proposal,
      rows.map((r) => ({ memberIndex: r.memberIndex, signature: r.signature })),
    )
  }

  /**
   * Run a proposal; a payout that settles the group's tab then records it. Each tapped transaction
   * waits out a background proof already running and holds new ones off; signing needs no prover.
   */
  const run = async (proposal: PotProposal, signatures: PotMemberSignature[]) => {
    const result = await runUserFlow(() => runPotProposal(deps, fragment, proposal, signatures))
    if (proposal.settles) groupTab?.onPayout?.(proposal, result.txHash)
    setSendingPayouts(true)
    void result.followUps.finally(() => {
      setSendingPayouts(false)
      void refresh()
    })
  }

  /** Sends what the pot owes from this tap: payouts left after it ended, or a refund past its date. */
  const sendPayouts = () =>
    void act("execute", async () => {
      setSendingPayouts(true)
      try {
        await runUserFlow(async () => {
          if (status.ended)
            await sendPotPayouts(deps, fragment, { reason: potPushReason(status.ended) })
          else await refundEveryone(deps, fragment, byAddress)
        })
      } finally {
        setSendingPayouts(false)
      }
    })

  /** A burn is checked against the profile, the link and the member's ticket before it is signed. */
  const assertOutOk = async (out: PotOutLeg | undefined) => {
    if (!out || !potAddress) return
    const problem = await potOutProblem(
      deps.wallet,
      params,
      AztecAddress.fromStringUnsafe(potAddress),
      out,
    )
    if (problem) throw new PotOutRefusedError(problem)
  }

  const outProblemCopy = (group: PotProposalGroup, problem: string) =>
    problem !== POT_OUT_STALE
      ? `This payment can't be approved: ${problem}.`
      : group.proposer === meIdx
      ? "The fee on this payment is out of date. Propose it again."
      : `The fee on this payment is out of date. Ask ${who(group.proposer)} to propose it again.`

  const propose = (proposals: PotProposal[]) => act("sign", () => signAndRun(proposals))

  const signAndRun = async (proposals: PotProposal[]) => {
    for (const proposal of proposals) await assertOutOk(proposal.out)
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
  }

  /** The proposer's own stale payment, again at fresh fees; the old one is hidden here. */
  const repropose = (group: PotProposalGroup) =>
    act("sign", async () => {
      const old = group.proposal
      const out = await repricePotPayment(
        params,
        AztecAddress.fromStringUnsafe(potAddress!),
        old.out!,
      )
      const fresh = newPotProposal("pay", members.length, {
        debits: old.debits,
        out,
        ...(old.memo ? { memo: old.memo } : {}),
      })
      await signAndRun([fresh])
      decline(group)
    })

  const approve = (group: PotProposalGroup) =>
    act("sign", async () => {
      await assertOutOk(group.proposal.out)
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

  // The goal is in DAI; the pot's figures are at the vault's price when it saves.
  const held = toDai(balance.total)
  const goal = params.potGoal
  const goalLine = goal
    ? `${held >= goal ? "Goal reached · " : ""}${fmtDai(held)} of ${fmtDai(goal)}${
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
              goal ? `${fmtDai(held)} of ${fmtDai(goal)}` : `${fmtDai(held)} in the pot`,
              saves ? "goes straight into savings" : undefined,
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
              {...(saves ? { feeFor: addFee } : {})}
              {...(addressProblem ? { addressProblem } : {})}
              {...(requoted && { requoted })}
              onAdd={(amount) => {
                setRequoted(undefined)
                void act("fund", async () => {
                  if (saves) {
                    const atomic = parseEscrowAmount(amount, decimals).atomic
                    try {
                      await runUserFlow(() => addToSavingPot(deps, fragment, atomic))
                    } catch (e) {
                      if (!(e instanceof SavingsQuoteChangedError)) throw e
                      // Nothing was sent: the next tap adds at the fee shown now.
                      setRequoted({ atomic, fee: e.quote.fee, message: e.message })
                      return
                    }
                  } else {
                    await runUserFlow(() => fundSplitLinkWeb(deps, params, amount))
                  }
                  setScreen("home")
                })
              }}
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
            undelivered={group.rows.some(
              (r) => r.memberIndex === meIdx && undelivered.has(r.signature),
            )}
            canNudge={Date.now() - nudgedAt(group.hash) > NUDGE_EVERY_MS}
            {...(outCheck?.hash === group.hash && outCheck.problem
              ? { checkProblem: outProblemCopy(group, outCheck.problem) }
              : {})}
            {...(outCheck?.hash === group.hash &&
            outCheck.problem === POT_OUT_STALE &&
            group.proposer === meIdx
              ? { onRepropose: () => void repropose(group) }
              : {})}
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
    // Late arrivals to a pot that saves are credited to their adder and paid back by the same tap.
    const owed = status.pendingPayouts.length > 0 || (saves && funds.credits.length > 0)
    const sendLabel = sendingPayouts ? "sending" : "not sent yet"
    // Only an empty pot leaves the list: money in it still needs a tap here.
    const removable = !owed && balance.total === 0n
    const removeTitle = `Remove ${potLabel(view)} from your list?`
    const remove = () => {
      hideLink(accountLocalStorage, fragment)
      navigate("/pots", { replace: true })
    }
    const mine = amounts[meIdx] ?? 0n
    const paidTotal = amounts.reduce((a, b) => a + b, 0n)
    const interest =
      saves && price && potAddress ? potEarned(potAddress, paidTotal, price.sharePrice) : 0n
    const groupId = params.potGroupId
    // Everyone else first, then "you".
    const approvers = ending
      ? [
          ...ending.signers.filter((i) => i !== meIdx).map(who),
          ...(ending.signers.includes(meIdx) ? ["you"] : []),
        ]
      : []
    return (
      <Shell
        host={host}
        title={potLabel(view)}
        onBack={leave}
        trailing={
          removable ? (
            <TopNavIconButton
              icon="ellipsis"
              ariaLabel="Pot settings"
              onClick={() => setRemoving(true)}
            />
          ) : undefined
        }
      >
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
              ? sendingPayouts
                ? "is on its way to your balance"
                : "is waiting to be sent"
              : "is in your balance"}
          </span>
        </div>
        <div
          className="ww-pay__summary ww-pot-summary--tight"
          style={{ marginTop: 16, gap: 12, borderRadius: 20 }}
        >
          {members.map((_, i) => (
            <MemberRow
              key={i}
              seed={seed(i)}
              label={who(i)}
              trailing={
                <span className="ww-pot-row__amount">
                  {stillPending(i)
                    ? `${figure(amounts[i] ?? 0n)} · ${sendLabel}`
                    : figure(amounts[i] ?? 0n)}
                </span>
              }
            />
          ))}
          {ending && (
            <div
              style={{
                display: "flex",
                flexDirection: "column",
                gap: 10,
                borderTop: "1px solid var(--border-hairline)",
                paddingTop: 10,
              }}
            >
              <Row label="Approved by" value={approvers.join(", ")} plain />
              {interest > 0n && (
                <Row label="Interest" value={`+${fmtDai(interest)}, split the same way`} plain />
              )}
              {ending.proposal.settles && (
                <Row label="Group debts" value="Settled in the payout" tone="green" />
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
          {owed && (
            <PrimaryGradientButton
              title={sendingPayouts ? "Sending payouts…" : "Send payouts"}
              isDisabled={!!busy || sendingPayouts}
              onClick={sendPayouts}
            />
          )}
          <PrimaryGradientButton
            buttonStyle={owed ? "dark" : "gradient"}
            title={groupId ? "Back to the group" : "Done"}
            onClick={() => (groupId ? navigate(groupRoute(groupId)) : leave())}
          />
        </div>
        {removing && (
          <Modal
            variant="bare"
            className="ww-confirm-sheet"
            label={removeTitle}
            onClose={() => setRemoving(false)}
          >
            <SheetDragHandle opacity={0.2} />
            <h2>{removeTitle}</h2>
            <p>
              It's {status.ended === "closed" ? "paid out" : "refunded"}, so nothing is left in it.
              This only hides it on this device: the others keep it, and its payments stay in
              Activity.
            </p>
            <div className="ww-confirm-sheet__buttons">
              <PrimaryGradientButton title="Remove from list" onClick={remove} />
              <button
                type="button"
                className="zkm-btn-reset zkm-pressable zkm-primary-btn ww-confirm-sheet__ghost"
                onClick={() => setRemoving(false)}
              >
                <span className="zkm-primary-btn__label">Cancel</span>
              </button>
            </div>
            <span className="ww-pot-hint">
              A pot with money in it stays on your list. Pay it out, refund everyone or cancel it
              first.
            </span>
          </Modal>
        )}
      </Shell>
    )
  }

  // ── Open ──
  const percent = goal && goal > 0n ? Number((held * 100n) / goal) : 0
  const uncounted = balance.uncounted.reduce((a, b) => a + b, 0n)
  const pastRefundDate = potHasCreditsToPush(
    status,
    BigInt(Math.floor(nowSec)) - REFUND_DATE_MARGIN_S,
    potGoalCheck(params, status, { saves, sharePrice, uncounted }),
    balance.uncounted,
  )
  const rate = savingsRate(price?.apy)
  const addedBy = balance.perMember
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
      trailing={
        <GlassCircleButton ariaLabel="Share pot link" onClick={share}>
          <Icon name="upload-line" size={20} color="#fff" />
        </GlassCircleButton>
      }
    >
      <div
        className="ww-pot-hero ww-group-hero"
        style={{ padding: 0, gap: 4, lineHeight: "normal" }}
      >
        <span className="ww-pot-hero__label">In the pot</span>
        <span className="ww-pot-hero__amount" data-testid="pot-held">
          <PotTickingFigure
            position={potSavingsPosition(balance.total, held, saves ? price : undefined)}
            plain={figureDai(held)}
            decimals={decimals}
          />
        </span>
        {goalLine && (
          <span className="ww-pot-hero__sub" data-tone={goal && held >= goal ? "green" : undefined}>
            {goalLine}
          </span>
        )}
        {saves && (
          <span className="ww-pot-hero__sub">
            {rate ? `Earning ${rate}` : "Savings"} · +
            <PotTickingFigure
              position={
                earned > 0n ? potSavingsPosition(status.held, toDai(status.held), price) : null
              }
              plain={fmtDai(earned)}
              decimals={decimals}
              at={(value) => earned + value - toDai(status.held)}
            />{" "}
            so far
          </span>
        )}
        {pastRefundDate && (
          <span className="ww-pot-hero__sub">
            The refund date has passed. Everyone gets back what they added.
          </span>
        )}
      </div>
      {goal && (
        <div style={{ marginTop: 14 }}>
          <ProgressBar percent={percent} />
        </div>
      )}
      {copied && (
        <span className="ww-pot-hint" style={{ textAlign: "center", marginTop: 8 }}>
          {openToLink
            ? "Link copied. Anyone with it can see the total and add."
            : "Link copied. Share it only with members."}
        </span>
      )}
      {openToLink && (
        <div style={{ marginTop: 8, display: "flex", justifyContent: "center" }}>
          <button
            type="button"
            className="zkm-btn-reset zkm-pressable ww-pot-pill"
            onClick={() => void copy(`${location.origin}${POT_CARD_PATH}#${fragment}`)}
          >
            Copy card link
          </button>
        </div>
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
      {pastRefundDate && (
        <div style={{ marginTop: 14 }}>
          <PrimaryGradientButton
            title={sendingPayouts ? "Refunding…" : "Refund everyone"}
            isDisabled={!!busy || sendingPayouts}
            onClick={sendPayouts}
          />
        </div>
      )}
      <div className="ww-group-pot__buttons" style={{ marginTop: 14 }}>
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
                label={describePotProposal(
                  g.proposal,
                  whoAddress,
                  fmt,
                  members.map((m) => m.toString()),
                )}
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

      <div style={{ marginTop: 14 }}>
        <div className="ww-pot-label" style={{ marginBottom: 14 }}>
          <span className="ww-pot-hero__label">
            Who added{adders > 0 ? ` · ${adders} ${adders === 1 ? "person" : "people"}` : ""}
          </span>
        </div>
        <div className="ww-pay__summary" style={{ gap: 12, padding: 14, borderRadius: 20 }}>
          {members.map((_, i) => {
            const amount = addedBy[i]!
            const value = !joined.includes(i)
              ? "Waiting to join"
              : amount > 0n
              ? figure(amount)
              : "Nothing yet"
            return (
              <MemberRow
                key={i}
                seed={seed(i)}
                label={who(i)}
                // A saving pot's chip-ins land in the creator's slot and name nobody.
                {...(openToLink && saves && i === 0 && { sub: "and chip-ins from the link" })}
                trailing={
                  <span className={amount > 0n ? "ww-pot-row__amount" : "ww-pot-row__status"}>
                    {value}
                  </span>
                }
              />
            )
          })}
          {balance.unattributed > 0n && (
            <MemberRow
              seed="?"
              label="Anonymous"
              colors={ANONYMOUS}
              trailing={<span className="ww-pot-row__amount">{figure(balance.unattributed)}</span>}
            />
          )}
          {adding > 0n && (
            <Row label="Adding to the pot" value={`${fmtDai(adding)} · ${POT_MOVE_ETA}`} plain />
          )}
        </div>
      </div>

      {groupTab?.onOpenGroup && (
        <div style={{ marginTop: 16 }}>
          <SettingsRow
            label={`Open ${groupTab.name}`}
            labelSize={14}
            onClick={groupTab.onOpenGroup}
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
      {host === "app" && <MessagingBanner starting />}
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
  return (
    <div className="ww-flow" style={{ marginInline: "auto" }}>
      {inner}
    </div>
  )
}
